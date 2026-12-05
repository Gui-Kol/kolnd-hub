// Modal da "Análise de espaço" (Meu PC → Saúde → Discos).
//
// SOMENTE LEITURA: a UI nunca apaga, move ou renomeia nada. Ela escolhe uma
// raiz (volume ou pasta), acompanha o progresso throttled do main, desenha o
// treemap squarified e permite abrir pastas/arquivos no Explorer — sempre pela
// rota revalidada no main (`analise-espaco:open-path`).
//
// Acessibilidade: `Modal` prende o foco e fecha com Esc; o treemap tem
// `role="img"` e uma tabela equivalente em `<details>`; o progresso usa
// `role="status"`/`aria-live`; entradas respeitam `prefers-reduced-motion`.

import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  ChevronLeft,
  FileText,
  FolderOpen,
  FolderSearch,
  HardDrive,
  Loader2,
  RefreshCw,
  Search
} from 'lucide-react'
import {
  ANALISE_MAX_DEPTH,
  normalizeCaminhoAnalise,
  type AnaliseEspacoPasta,
  type AnaliseEspacoProgress,
  type AnaliseEspacoResultado
} from '../../../shared/analiseEspaco'
import type { SaudeDiscoVolume } from '../types'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { layoutTreemap, type TreemapRect } from '../lib/treemap'
import { Badge, Button, Modal } from './ui'

interface AnaliseEspacoModalProps {
  volumes: SaudeDiscoVolume[]
  onClose: () => void
}

type Fase = 'escolha' | 'confirmacao' | 'analisando' | 'resultado'

interface Pendente {
  caminho: string
  chave: string
}

const TREEMAP_LARGURA = 1000
const TREEMAP_ALTURA = 600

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

function formatNumber(value: number): string {
  return value.toLocaleString('pt-BR')
}

function formatDuracao(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const segundos = ms / 1000
  if (segundos < 60) {
    return `${segundos.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`
  }
  const minutos = Math.floor(segundos / 60)
  const resto = Math.round(segundos % 60)
  return `${minutos} min ${resto} s`
}

function formatPercent(bytes: number, total: number): string {
  if (!Number.isFinite(total) || total <= 0) return '—'
  return `${((bytes / total) * 100).toLocaleString('pt-BR', {
    maximumFractionDigits: 1
  })}%`
}

function letraDoCaminho(caminho: string): string | null {
  const match = normalizeCaminhoAnalise(caminho).match(/^([A-Za-z]):/)
  return match ? `${match[1].toUpperCase()}:` : null
}

function chaveVolume(caminho: string): string {
  const normalizado = normalizeCaminhoAnalise(caminho)
  if (normalizado.startsWith('\\\\')) {
    const partes = normalizado.slice(2).split('\\')
    return `unc:${partes.slice(0, 2).join('\\')}`.toLowerCase()
  }
  return letraDoCaminho(normalizado) ?? normalizado.toLowerCase()
}

function precisaConfirmacao(caminho: string, volumes: SaudeDiscoVolume[]): boolean {
  const normalizado = normalizeCaminhoAnalise(caminho)
  if (normalizado.startsWith('\\\\')) return true
  const letra = letraDoCaminho(normalizado)
  if (!letra) return false
  const volume = volumes.find((item) => item.letra?.toUpperCase() === letra)
  const tipo = volume?.tipoUnidade?.trim().toLowerCase() ?? ''
  return ['removable', 'network', 'cdrom', 'cd-rom', 'cd_rom'].includes(tipo)
}

function pastaAcima(caminho: string): string | null {
  const normalizado = normalizeCaminhoAnalise(caminho)
  if (/^[A-Za-z]:\\$/.test(normalizado)) return null
  const semFinal = normalizado.replace(/\\+$/, '')
  if (!semFinal) return null

  if (semFinal.startsWith('\\\\')) {
    const partes = semFinal.slice(2).split('\\')
    if (partes.length <= 2) return null
    partes.pop()
    return `\\\\${partes.join('\\')}`
  }

  const partes = semFinal.split('\\')
  if (partes.length <= 1) return null
  partes.pop()
  const pai = partes.join('\\')
  return /^[A-Za-z]:$/.test(pai) ? `${pai}\\` : pai
}

function truncarRotulo(label: string, largura: number): string {
  const maximo = Math.max(3, Math.floor((largura - 16) / 8))
  if (label.length <= maximo) return label
  return `${label.slice(0, Math.max(1, maximo - 1))}…`
}

function caminhoAbreviado(caminho: string, raiz: string): string {
  const normalizado = normalizeCaminhoAnalise(caminho)
  const base = normalizeCaminhoAnalise(raiz)
  const prefixo = base.endsWith('\\') ? base : `${base}\\`
  if (normalizado.toLowerCase().startsWith(prefixo.toLowerCase())) {
    return normalizado.slice(prefixo.length)
  }
  return normalizado
}

function LinhaResumo({
  rotulo,
  valor,
  detalhe
}: {
  rotulo: string
  valor: string
  detalhe?: string
}): JSX.Element {
  return (
    <div className="rounded-control border border-[var(--border-subtle)] bg-surface-2/60 px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
        {rotulo}
      </p>
      <p className="mt-0.5 text-sm font-semibold text-ink-primary">{valor}</p>
      {detalhe && <p className="mt-0.5 text-[10px] text-ink-tertiary">{detalhe}</p>}
    </div>
  )
}

function Treemap({
  pastas,
  outrosBytes,
  onAbrirPasta
}: {
  pastas: AnaliseEspacoPasta[]
  outrosBytes: number
  onAbrirPasta: (pasta: AnaliseEspacoPasta) => void
}): JSX.Element {
  const retangulos = useMemo<TreemapRect[]>(() => {
    const itens = pastas.map((pasta) => ({
      id: pasta.caminho,
      label: pasta.nome,
      value: pasta.bytes
    }))
    if (outrosBytes > 0) itens.push({ id: '__outros', label: 'Outros', value: outrosBytes })
    return layoutTreemap(itens, TREEMAP_LARGURA, TREEMAP_ALTURA)
  }, [pastas, outrosBytes])

  if (retangulos.length === 0) {
    return (
      <p className="rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-4 text-[11px] text-ink-secondary">
        Nenhuma pasta com tamanho para desenhar. O total pode estar em arquivos soltos na raiz —
        eles aparecem em “Outros” quando houver espaço.
      </p>
    )
  }

  const porId = new Map(pastas.map((pasta) => [pasta.caminho, pasta]))
  const total = pastas.reduce((soma, pasta) => soma + pasta.bytes, 0) + outrosBytes

  return (
    <svg
      viewBox={`0 0 ${TREEMAP_LARGURA} ${TREEMAP_ALTURA}`}
      role="img"
      aria-label={`Treemap das maiores pastas: ${pastas.length} pastas e o grupo Outros, total de ${formatBytes(total)}.`}
      className="h-auto w-full rounded-control border border-[var(--border-subtle)] bg-surface-sunken"
    >
      {retangulos.map((rect, index) => {
        const pasta = porId.get(rect.id)
        const outros = rect.id === '__outros'
        const mostrarTexto = rect.width > 74 && rect.height > 22
        return (
          <g
            key={rect.id}
            {...(outros
              ? {}
              : {
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': `${rect.label}: ${formatBytes(rect.value)}. Analisar esta pasta.`,
                  onClick: () => pasta && onAbrirPasta(pasta),
                  onKeyDown: (event: React.KeyboardEvent<SVGGElement>) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      if (pasta) onAbrirPasta(pasta)
                    }
                  }
                })}
            className={outros ? '' : 'cursor-pointer outline-none focus-visible:opacity-80'}
          >
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              rx={4}
              fill={
                outros
                  ? 'var(--surface-2)'
                  : index % 2 === 0
                    ? 'var(--accent-muted)'
                    : 'var(--surface-3)'
              }
              stroke="var(--border-subtle)"
              strokeWidth={2}
            >
              <title>{`${rect.label} — ${formatBytes(rect.value)}`}</title>
            </rect>
            {mostrarTexto && (
              <text
                x={rect.x + 8}
                y={rect.y + 18}
                fill="var(--ink-primary)"
                fontSize={14}
                fontWeight={600}
                pointerEvents="none"
              >
                {truncarRotulo(rect.label, rect.width)}
              </text>
            )}
            {mostrarTexto && (
              <text
                x={rect.x + 8}
                y={rect.y + 36}
                fill="var(--ink-secondary)"
                fontSize={12}
                pointerEvents="none"
              >
                {formatBytes(rect.value)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

export function AnaliseEspacoModal({ volumes, onClose }: AnaliseEspacoModalProps): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const analisandoRef = useRef(false)
  const confirmadosRef = useRef<Set<string>>(new Set())

  const [fase, setFase] = useState<Fase>('escolha')
  const [pendente, setPendente] = useState<Pendente | null>(null)
  const [progresso, setProgresso] = useState<AnaliseEspacoProgress | null>(null)
  const [resultado, setResultado] = useState<AnaliseEspacoResultado | null>(null)
  const [caminhoAtual, setCaminhoAtual] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [erroAcao, setErroAcao] = useState<string | null>(null)
  const [cancelando, setCancelando] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = window.api.onAnaliseEspacoProgress((proximo) => {
      if (mountedRef.current && analisandoRef.current) setProgresso(proximo)
    })
    return () => {
      mountedRef.current = false
      unsubscribe()
      if (analisandoRef.current) {
        analisandoRef.current = false
        void window.api.analiseEspacoCancel()
      }
    }
  }, [])

  async function iniciarAnalise(caminho: string, confirmarVolumeEspecial = false): Promise<void> {
    const normalizado = normalizeCaminhoAnalise(caminho)
    if (!normalizado) {
      setErro('Não foi possível usar este caminho. Escolha outra pasta.')
      return
    }

    const chave = chaveVolume(normalizado)
    const jaConfirmado = confirmadosRef.current.has(chave)
    const confirmar = confirmarVolumeEspecial || jaConfirmado
    if (!confirmar && precisaConfirmacao(normalizado, volumes)) {
      setPendente({ caminho: normalizado, chave })
      setFase('confirmacao')
      setErro(null)
      return
    }

    setFase('analisando')
    setProgresso(null)
    setResultado(null)
    setErro(null)
    setErroAcao(null)
    setCancelando(false)
    setCaminhoAtual(normalizado)
    setPendente(null)
    analisandoRef.current = true

    try {
      const resposta = await window.api.analiseEspacoStart({
        path: normalizado,
        ...(confirmar ? { confirmarVolumeEspecial: true } : {})
      })
      if (!mountedRef.current) return

      if (!resposta.ok) {
        setErro(resposta.error ?? 'Não foi possível concluir a análise de espaço.')
        setFase('escolha')
        return
      }
      if (resposta.requerConfirmacao) {
        setPendente({ caminho: normalizado, chave })
        setFase('confirmacao')
        return
      }
      if (resposta.resultado) {
        setResultado(resposta.resultado)
        setCaminhoAtual(resposta.resultado.raiz)
        setFase('resultado')
      }
    } catch {
      if (mountedRef.current) {
        setErro('Não foi possível concluir a análise de espaço agora.')
        setFase('escolha')
      }
    } finally {
      analisandoRef.current = false
      if (mountedRef.current) setCancelando(false)
    }
  }

  async function escolherPasta(): Promise<void> {
    setErro(null)
    setErroAcao(null)
    try {
      const escolhida = await window.api.pickAppPath(
        'directory',
        caminhoAtual || undefined,
        'Selecionar a pasta para analisar'
      )
      if (!mountedRef.current) return
      if (!escolhida.success || !escolhida.path) return
      await iniciarAnalise(escolhida.path)
    } catch {
      if (mountedRef.current) setErro('Não foi possível abrir o seletor de pastas agora.')
    }
  }

  async function cancelarAnalise(): Promise<void> {
    if (!analisandoRef.current || cancelando) return
    setCancelando(true)
    try {
      await window.api.analiseEspacoCancel()
    } catch {
      if (mountedRef.current) setErroAcao('Não foi possível pedir o cancelamento agora.')
    }
  }

  async function abrirNoExplorer(caminho: string): Promise<void> {
    setErroAcao(null)
    try {
      const resposta = await window.api.analiseEspacoOpenPath(caminho)
      if (!resposta.ok) {
        if (mountedRef.current) {
          setErroAcao(resposta.error ?? 'Não foi possível abrir este item no Explorer.')
        }
      }
    } catch {
      if (mountedRef.current) setErroAcao('Não foi possível abrir este item no Explorer agora.')
    }
  }

  function analisarPasta(pasta: AnaliseEspacoPasta): void {
    void iniciarAnalise(pasta.caminho)
  }

  function novaAnalise(): void {
    setFase('escolha')
    setResultado(null)
    setProgresso(null)
    setPendente(null)
    setCaminhoAtual('')
    setErro(null)
    setErroAcao(null)
  }

  function confirmarEAnalisar(): void {
    if (!pendente) return
    confirmadosRef.current.add(pendente.chave)
    void iniciarAnalise(pendente.caminho, true)
  }

  const pai = resultado ? pastaAcima(resultado.raiz) : null
  const total = resultado?.totalBytes ?? 0
  const limites = resultado?.limites
  const limiteAtingido =
    limites !== undefined && (limites.tempo || limites.entradas || limites.profundidade)

  const footer = (
    <Button variant="secondary" onClick={onClose}>
      Fechar
    </Button>
  )

  return (
    <Modal title="Análise de espaço" className="max-w-4xl" footer={footer} onClose={onClose}>
      <div className="space-y-5">
        <p className="text-xs leading-relaxed text-ink-secondary">
          A análise é <strong className="text-ink-primary">somente leitura</strong>: o Hub lê nomes
          e tamanhos, sem abrir o conteúdo dos arquivos. Nada é apagado, movido ou alterado, e
          nenhum administrador é solicitado.
        </p>

        {erro && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
            <p className="text-[11px] leading-relaxed text-ink-secondary">{erro}</p>
          </div>
        )}

        {erroAcao && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
            <p className="text-[11px] leading-relaxed text-ink-secondary">{erroAcao}</p>
          </div>
        )}

        {fase === 'escolha' && (
          <motion.div {...entranceProps(reduced, { y: 8 })} className="space-y-4">
            <div className="space-y-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                Volumes disponíveis
              </p>
              {volumes.length > 0 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {volumes.map((volume) => {
                    const letra = volume.letra
                    if (!letra) return null
                    return (
                      <button
                        key={letra}
                        type="button"
                        onClick={() => void iniciarAnalise(`${letra}\\`)}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-2.5 text-left transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <HardDrive
                            size={16}
                            className="shrink-0 text-accent"
                            aria-hidden="true"
                          />
                          <span className="min-w-0">
                            <span className="block font-mono text-xs font-semibold text-ink-primary">
                              {letra}
                            </span>
                            <span className="block truncate text-[11px] text-ink-secondary">
                              {volume.rotulo ?? 'Sem rótulo'}
                              {volume.tipoUnidade ? ` · ${volume.tipoUnidade}` : ''}
                            </span>
                          </span>
                        </span>
                        <span className="text-[10px] text-ink-tertiary">
                          {formatBytes(volume.livreBytes.valor)} livres
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-3 text-[11px] text-ink-secondary">
                  Nenhum volume com letra foi lido agora. Use “Escolher outra pasta…” para indicar
                  uma pasta.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => void escolherPasta()}>
                <FolderSearch size={14} aria-hidden="true" />
                Escolher outra pasta…
              </Button>
              <span className="text-[10px] text-ink-tertiary">
                Pastas protegidas do Windows não são analisadas.
              </span>
            </div>
          </motion.div>
        )}

        {fase === 'confirmacao' && pendente && (
          <motion.div {...entranceProps(reduced, { y: 8 })} className="space-y-4">
            <div className="flex items-start gap-3 rounded-control border border-warn-border bg-warn-bg px-3 py-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-[13px] font-semibold text-ink-primary">
                  Confirmar análise em unidade removível ou de rede
                </p>
                <p className="text-[11px] leading-relaxed text-ink-secondary">
                  Esse tipo de volume pode ser lento ou ficar indisponível no meio da leitura. A
                  análise continua sendo somente leitura e pode ser cancelada a qualquer momento.
                </p>
                <p className="break-all font-mono text-[10px] leading-relaxed text-ink-tertiary">
                  {pendente.caminho}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={confirmarEAnalisar}>
                <Search size={14} aria-hidden="true" />
                Continuar
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setPendente(null)
                  setFase('escolha')
                }}
              >
                Cancelar
              </Button>
            </div>
          </motion.div>
        )}

        {fase === 'analisando' && (
          <motion.div
            {...entranceProps(reduced, { y: 8 })}
            role="status"
            aria-live="polite"
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Loader2 size={16} className="animate-spin text-accent" aria-hidden="true" />
              <p className="text-[13px] font-semibold text-ink-primary">
                Analisando {caminhoAtual}…
              </p>
            </div>
            <div className="h-1.5 overflow-hidden rounded-pill bg-surface-2" aria-hidden="true">
              <div className="h-full w-1/3 animate-pulse rounded-pill bg-accent motion-reduce:animate-none" />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <LinhaResumo rotulo="Entradas" valor={formatNumber(progresso?.entradas ?? 0)} />
              <LinhaResumo rotulo="Pastas" valor={formatNumber(progresso?.pastas ?? 0)} />
              <LinhaResumo rotulo="Arquivos" valor={formatNumber(progresso?.arquivos ?? 0)} />
              <LinhaResumo rotulo="Tempo" valor={formatDuracao(progresso?.decorridoMs ?? 0)} />
            </div>
            <p className="text-[11px] text-ink-secondary">
              {formatBytes(progresso?.bytes ?? 0)} lidos até agora. O total definitivo aparece no
              fim; o progresso é atualizado no máximo a cada 150 ms.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                onClick={() => void cancelarAnalise()}
                disabled={cancelando}
              >
                {cancelando ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} aria-hidden="true" />
                )}
                {cancelando ? 'Cancelando…' : 'Cancelar'}
              </Button>
              <span className="text-[10px] text-ink-tertiary">
                O resultado parcial é mantido se você cancelar.
              </span>
            </div>
          </motion.div>
        )}

        {fase === 'resultado' && resultado && (
          <motion.div {...entranceProps(reduced, { y: 8 })} className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="accent">Análise</Badge>
                  {resultado.parcial && <Badge tone="warning">Parcial</Badge>}
                  {resultado.cancelado && <Badge tone="danger">Cancelada</Badge>}
                </div>
                <p className="break-all font-mono text-[11px] leading-relaxed text-ink-secondary">
                  {resultado.raiz}
                </p>
                <p className="text-[10px] text-ink-tertiary">
                  Concluída em {formatDuracao(resultado.duracaoMs)} ·{' '}
                  {new Date(resultado.at).toLocaleString('pt-BR')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void abrirNoExplorer(resultado.raiz)}
                >
                  <ExternalLinkIcon />
                  Abrir no Explorer
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void escolherPasta()}>
                  <FolderSearch size={14} aria-hidden="true" />
                  Escolher pasta…
                </Button>
              </div>
            </div>

            {resultado.cancelado && (
              <p className="rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-[11px] leading-relaxed text-ink-secondary">
                A análise foi cancelada. Os números abaixo refletem apenas o que foi lido antes do
                cancelamento — não representam o volume inteiro.
              </p>
            )}

            {limiteAtingido && (
              <p className="rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-[11px] leading-relaxed text-ink-secondary">
                Limite atingido
                {limites?.tempo ? ' (tempo)' : ''}
                {limites?.entradas ? ' (quantidade de entradas)' : ''}
                {limites?.profundidade
                  ? ` (profundidade máxima de ${ANALISE_MAX_DEPTH} níveis)`
                  : ''}
                . O resultado é parcial e não deve ser lido como o tamanho completo da raiz.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <LinhaResumo rotulo="Total lido" valor={formatBytes(resultado.totalBytes)} />
              <LinhaResumo
                rotulo="Pastas"
                valor={formatNumber(resultado.contagens.pastas)}
                detalhe={`${formatNumber(resultado.contagens.pastasIgnoradas)} protegidas`}
              />
              <LinhaResumo
                rotulo="Arquivos"
                valor={formatNumber(resultado.contagens.arquivos)}
                detalhe={`${formatNumber(resultado.contagens.semAcesso)} sem acesso`}
              />
              <LinhaResumo
                rotulo="Links ignorados"
                valor={formatNumber(resultado.contagens.symlinksIgnorados)}
              />
              <LinhaResumo
                rotulo="Entradas visitadas"
                valor={formatNumber(resultado.contagens.entradas)}
              />
              <LinhaResumo rotulo="Outros" valor={formatBytes(resultado.outrosBytes)} />
            </div>

            {resultado.contagens.semAcesso > 0 && (
              <p className="text-[11px] leading-relaxed text-ink-tertiary">
                {formatNumber(resultado.contagens.semAcesso)} item(ns) não puderam ser lidos (sem
                permissão, em uso ou removidos durante a análise) e não entram no tamanho.
              </p>
            )}

            <div className="space-y-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                Mapa de espaço — filhos diretos
              </p>
              <Treemap
                pastas={resultado.pastas}
                outrosBytes={resultado.outrosBytes}
                onAbrirPasta={analisarPasta}
              />
              {(resultado.pastas.length > 0 || resultado.outrosBytes > 0) && (
                <details className="rounded-control border border-[var(--border-subtle)] bg-surface-2/40 px-3 py-2">
                  <summary className="cursor-pointer text-[11px] font-semibold text-ink-secondary">
                    Ver como lista
                  </summary>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="text-[10px] uppercase tracking-wider text-ink-tertiary">
                          <th className="py-1 pr-3 font-semibold">Pasta</th>
                          <th className="py-1 pr-3 text-right font-semibold">Tamanho</th>
                          <th className="py-1 text-right font-semibold">% do total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resultado.pastas.map((pasta) => (
                          <tr
                            key={pasta.caminho}
                            className="border-t border-[var(--border-subtle)]"
                          >
                            <td className="break-all py-1 pr-3 text-ink-secondary">{pasta.nome}</td>
                            <td className="py-1 pr-3 text-right text-ink-secondary">
                              {formatBytes(pasta.bytes)}
                            </td>
                            <td className="py-1 text-right text-ink-secondary">
                              {formatPercent(pasta.bytes, total)}
                            </td>
                          </tr>
                        ))}
                        {resultado.outrosBytes > 0 && (
                          <tr className="border-t border-[var(--border-subtle)]">
                            <td className="py-1 pr-3 text-ink-tertiary">Outros</td>
                            <td className="py-1 pr-3 text-right text-ink-tertiary">
                              {formatBytes(resultado.outrosBytes)}
                            </td>
                            <td className="py-1 text-right text-ink-tertiary">
                              {formatPercent(resultado.outrosBytes, total)}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                    Maiores pastas
                  </h3>
                  <span className="text-[10px] text-ink-tertiary">
                    {resultado.pastas.length} no top
                  </span>
                </div>
                {resultado.pastas.length === 0 ? (
                  <p className="text-[11px] text-ink-tertiary">
                    Nenhuma pasta filha entrou no resultado.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {resultado.pastas.map((pasta) => (
                      <li
                        key={pasta.caminho}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-2/40 px-2.5 py-1.5"
                      >
                        <span className="min-w-0">
                          <span className="block break-all text-[11px] font-semibold text-ink-primary">
                            {pasta.nome}
                          </span>
                          <span className="block text-[10px] text-ink-tertiary">
                            {formatBytes(pasta.bytes)} · {formatPercent(pasta.bytes, total)}
                          </span>
                        </span>
                        <span className="flex shrink-0 gap-1">
                          <Button size="sm" variant="ghost" onClick={() => analisarPasta(pasta)}>
                            Analisar
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Abrir ${pasta.nome} no Explorer`}
                            onClick={() => void abrirNoExplorer(pasta.caminho)}
                          >
                            <FolderOpen size={13} aria-hidden="true" />
                          </Button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
                    Maiores arquivos
                  </h3>
                  <span className="text-[10px] text-ink-tertiary">
                    {resultado.arquivos.length} no top
                  </span>
                </div>
                {resultado.arquivos.length === 0 ? (
                  <p className="text-[11px] text-ink-tertiary">
                    Nenhum arquivo entrou no resultado.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {resultado.arquivos.map((arquivo) => (
                      <li
                        key={arquivo.caminho}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-2/40 px-2.5 py-1.5"
                      >
                        <span className="flex min-w-0 items-start gap-2">
                          <FileText
                            size={13}
                            className="mt-0.5 shrink-0 text-ink-tertiary"
                            aria-hidden="true"
                          />
                          <span className="min-w-0">
                            <span className="block break-all text-[11px] font-semibold text-ink-primary">
                              {arquivo.nome}
                            </span>
                            <span className="block break-all text-[10px] text-ink-tertiary">
                              {caminhoAbreviado(arquivo.caminho, resultado.raiz)} ·{' '}
                              {formatBytes(arquivo.bytes)}
                            </span>
                          </span>
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Abrir ${arquivo.nome} no Explorer`}
                          onClick={() => void abrirNoExplorer(arquivo.caminho)}
                        >
                          <FolderOpen size={13} aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => pai && void iniciarAnalise(pai)}
                disabled={!pai}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                Analisar a pasta acima
              </Button>
              <Button size="sm" variant="secondary" onClick={novaAnalise}>
                <RefreshCw size={14} aria-hidden="true" />
                Nova análise
              </Button>
            </div>
          </motion.div>
        )}
      </div>
    </Modal>
  )
}

function ExternalLinkIcon(): JSX.Element {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  )
}
