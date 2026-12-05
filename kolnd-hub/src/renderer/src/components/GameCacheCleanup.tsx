import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, HardDrive, Loader2, ScanSearch, ShieldCheck, Trash2 } from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import type {
  GameCacheCleanResult,
  GameCachePreviewResult,
  GameCacheTargetId,
  GameCacheUsage
} from '../types'
import { Button, Card, Modal } from './ui'

/** Formata bytes em KB/MB/GB para o usuário final. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const gb = 1024 ** 3
  const mb = 1024 ** 2
  const kb = 1024
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / kb))} KB`
}

function usageLabel(usage: GameCacheUsage): string {
  if (usage === 'sim') return 'sim'
  if (usage === 'nao') return 'não'
  return 'não verificado'
}

const PREVIEW_ERROR =
  'Não foi possível analisar os caches de jogos agora. Tente novamente em alguns instantes.'
const CLEAN_ERROR =
  'Não foi possível concluir a limpeza dos caches. Tente novamente em alguns instantes.'

/**
 * Seção "Caches de jogos" de Meu PC → Saúde → Limpeza.
 *
 * A limpeza de temporários tem estado/modal próprios neste app; esta seção é
 * independente: pré-visualiza, exige seleção explícita, confirma em um modal
 * separado e mostra o resultado honesto por alvo.
 */
export function GameCacheCleanup(): JSX.Element {
  const reduced = useReducedMotion()
  const [preview, setPreview] = useState<GameCachePreviewResult | null>(null)
  const [selected, setSelected] = useState<Set<GameCacheTargetId>>(new Set())
  const [result, setResult] = useState<GameCacheCleanResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const runPreview = async (): Promise<void> => {
    if (analyzing) return
    setAnalyzing(true)
    setError(null)
    try {
      const res = await window.api.previewGameCaches()
      if (!mountedRef.current) return
      setPreview(res)
      setSelected(new Set())
      if (!res.ok) setError(res.error ?? PREVIEW_ERROR)
    } catch {
      if (mountedRef.current) setError(PREVIEW_ERROR)
    } finally {
      if (mountedRef.current) setAnalyzing(false)
    }
  }

  const toggleTarget = (id: GameCacheTargetId): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const runCleanup = async (): Promise<void> => {
    if (cleaning || selected.size === 0) return
    const alvos = [...selected]
    setShowConfirm(false)
    setCleaning(true)
    setResult(null)
    setError(null)
    try {
      const res = await window.api.cleanGameCaches(alvos)
      if (!mountedRef.current) return
      setResult(res)
      setSelected(new Set())
      if (!res.ok) {
        setError(res.error ?? CLEAN_ERROR)
        return
      }
      // Após limpar, reanalisa para refletir o estado real (tamanho/uso).
      await runPreview()
    } catch {
      if (mountedRef.current) setError(CLEAN_ERROR)
    } finally {
      if (mountedRef.current) setCleaning(false)
    }
  }

  const closeConfirm = (): void => {
    if (cleaning) return
    setShowConfirm(false)
  }

  const targets = preview?.ok ? preview.targets : []
  const selectedTargets = targets.filter((target) => selected.has(target.id))
  const steamSelected = selected.has('steam-shadercache')
  const alertMessage = error ?? (result && !result.ok ? result.error : null)

  return (
    <div className="space-y-4">
      {/* ── Cartão da seção ──────────────────────────────── */}
      <Card className="space-y-5 p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2">
            <HardDrive size={20} className="text-accent" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1.5">
            <h3 className="text-base font-semibold tracking-tight text-ink-primary">
              Caches de jogos
            </h3>
            <p className="text-[12px] leading-relaxed text-ink-secondary">
              Pré-visualiza caches de shader conhecidos e limpa somente o conteúdo das pastas
              permitidas. As pastas raiz são mantidas, arquivos em uso são ignorados e nada de
              saves, documentos ou configurações de jogos é tocado.
            </p>
          </div>
        </div>

        <div>
          <Button
            variant="secondary"
            size="md"
            onClick={() => void runPreview()}
            disabled={analyzing || cleaning}
          >
            {analyzing ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Analisando…
              </>
            ) : (
              <>
                <ScanSearch size={14} aria-hidden="true" />
                Analisar caches
              </>
            )}
          </Button>
        </div>

        {preview?.ok && targets.length === 0 && (
          <p className="text-[12px] text-ink-secondary">
            Nenhum cache de jogo foi encontrado nesta máquina.
          </p>
        )}

        {targets.length > 0 && (
          <ul className="space-y-3">
            {targets.map((target) => (
              <li
                key={target.id}
                className="rounded-control border border-[var(--border-subtle)] bg-surface-2 p-4"
              >
                <label className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(target.id)}
                    disabled={!target.podeLimpar || cleaning || analyzing}
                    onChange={() => toggleTarget(target.id)}
                    aria-label={`Selecionar ${target.label}`}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-accent disabled:cursor-not-allowed disabled:opacity-40"
                  />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-ink-primary">
                        {target.label}
                      </span>
                      <span
                        className={`rounded-pill border px-2 py-0.5 text-[10px] font-bold ${
                          target.emUso === 'sim'
                            ? 'border-warn-border bg-warn-bg text-warn'
                            : 'border-[var(--border-strong)] bg-surface-1 text-ink-tertiary'
                        }`}
                      >
                        Em uso: {usageLabel(target.emUso)}
                      </span>
                    </span>

                    {target.paths.length > 0 && (
                      <span className="block break-all font-mono text-[10px] leading-relaxed text-ink-tertiary">
                        {target.paths.join(' · ')}
                      </span>
                    )}

                    <span className="block text-[11px] text-ink-secondary">
                      {target.truncated ? '≥ ' : ''}
                      {formatBytes(target.sizeBytes)} · {target.fileCount}{' '}
                      {target.fileCount === 1 ? 'arquivo' : 'arquivos'}
                      {target.truncated ? ' · medição parcial' : ''}
                    </span>

                    {!target.podeLimpar && target.motivo && (
                      <span className="block text-[11px] leading-relaxed text-warn">
                        {target.motivo}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}

        <div>
          <Button
            variant="danger"
            size="md"
            onClick={() => setShowConfirm(true)}
            disabled={selected.size === 0 || cleaning || analyzing}
          >
            <Trash2 size={14} aria-hidden="true" />
            Limpar selecionados
            {selected.size > 0 ? ` (${selected.size})` : ''}
          </Button>
        </div>
      </Card>

      {/* ── Resultado por alvo ───────────────────────────── */}
      {result?.ok && (
        <motion.div
          {...entranceProps(reduced, { y: 10 })}
          role="status"
          aria-live="polite"
          className="space-y-3 rounded-card border border-success-border bg-success-bg p-5"
        >
          <p className="text-[13px] font-semibold leading-relaxed text-success">
            {`✅ ${result.arquivos} arquivo${result.arquivos === 1 ? '' : 's'} removido${
              result.arquivos === 1 ? '' : 's'
            } · ${formatBytes(result.bytes)} liberados${
              result.pulados > 0
                ? ` · ${result.pulados} ignorado${result.pulados === 1 ? '' : 's'} (em uso/sem permissão)`
                : ''
            }${result.erros > 0 ? ` · ${result.erros} com erro` : ''}`}
          </p>
          <ul className="space-y-1.5 text-[11px] leading-relaxed text-ink-secondary">
            {result.targets.map((target) => (
              <li key={target.id}>
                <span className="font-semibold text-ink-primary">{target.label}:</span>{' '}
                {target.arquivos} arquivo{target.arquivos === 1 ? '' : 's'} ·{' '}
                {formatBytes(target.bytes)}
                {target.pulados > 0 ? ` · ${target.pulados} ignorado(s)` : ''}
                {target.erros > 0 ? ` · ${target.erros} com erro` : ''}
                {target.motivo ? ` — ${target.motivo}` : ''}
              </li>
            ))}
          </ul>
        </motion.div>
      )}

      {/* ── Erro ─────────────────────────────────────────── */}
      {alertMessage && (
        <motion.div
          {...entranceProps(reduced, { y: 10 })}
          role="alert"
          className="flex items-start gap-3 rounded-card border border-danger-border bg-danger-bg p-5"
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-[13px] font-semibold text-danger">
              Não foi possível concluir a operação
            </p>
            <p className="text-[11px] leading-relaxed text-ink-secondary">{alertMessage}</p>
          </div>
        </motion.div>
      )}

      {/* ── Modal de confirmação próprio ─────────────────── */}
      {showConfirm && (
        <Modal
          title="Limpar caches de jogos?"
          onClose={closeConfirm}
          disableClose={cleaning}
          closeLabel="Fechar"
          footer={
            <>
              <Button variant="secondary" size="md" onClick={closeConfirm} disabled={cleaning}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                size="md"
                onClick={() => void runCleanup()}
                disabled={cleaning}
              >
                {cleaning ? (
                  <>
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    Limpando…
                  </>
                ) : (
                  <>
                    <Trash2 size={14} aria-hidden="true" />
                    Limpar agora
                  </>
                )}
              </Button>
            </>
          }
        >
          <div className="space-y-5">
            <div className="flex h-11 w-11 items-center justify-center rounded-control border border-warn-border bg-warn-bg">
              <ShieldCheck size={20} className="text-warn" aria-hidden="true" />
            </div>

            <div className="space-y-2 text-[12px] leading-relaxed">
              <p className="text-ink-primary">A limpeza vai remover o conteúdo de:</p>
              <ul className="list-disc space-y-1 pl-5 text-ink-secondary">
                {selectedTargets.map((target) => (
                  <li key={target.id}>
                    {target.label}
                    {target.paths.length > 0 ? (
                      <span className="block break-all font-mono text-[10px] text-ink-tertiary">
                        {target.paths.join(' · ')}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              <p className="text-ink-secondary">
                As pastas raiz são mantidas. Arquivos em uso ou sem permissão são ignorados e
                contados no resultado; nenhuma elevação de administrador é pedida.
              </p>
              {steamSelected && (
                <p className="rounded-control border border-warn-border bg-warn-bg p-3 text-[11px] text-warn">
                  O jogo pode engasgar na primeira execução enquanto recompila os shaders.
                </p>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
