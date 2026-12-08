import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ClipboardCopy,
  ExternalLink,
  Loader2,
  Monitor,
  Settings2,
  Wifi
} from 'lucide-react'
import type { DisplayInfo } from '../../../shared/display'
import {
  PRONTIDAO_BITRATE_REFERENCIA,
  avaliarDisplayStreaming,
  comporSnapshot,
  resumirProntidao,
  type ProntidaoAlvo,
  type ProntidaoItem,
  type ProntidaoItemId,
  type ProntidaoSnapshot,
  type ProntidaoStatus
} from '../../../shared/prontidao-streaming'
import { isValidIpv4 } from '../../../shared/redeDns'
import { Badge, Button, Input, Modal } from './ui'
import type { BadgeTone } from './ui'

interface StreamingReadinessModalProps {
  onClose: () => void
  onOpenKloud: () => void
  onOpenPanel: () => void
  onOpenSettings: () => void
  onToast?: (msg: string, kind: 'success' | 'error' | 'info') => void
}

type AlvoTipo = 'gateway' | 'manual'

const ORDEM_ITENS: ProntidaoItemId[] = [
  'servico',
  'processo',
  'portas_tcp',
  'portas_udp',
  'encoder',
  'display',
  'rede',
  'disco',
  'temperatura'
]

const STATUS_META: Record<ProntidaoStatus, { label: string; tone: BadgeTone }> = {
  ok: { label: 'OK', tone: 'success' },
  atencao: { label: 'Atenção', tone: 'warning' },
  nao_pronto: { label: 'Não pronto', tone: 'danger' },
  nao_verificado: { label: 'Não verificado', tone: 'neutral' }
}

function ordenarItens(itens: readonly ProntidaoItem[]): ProntidaoItem[] {
  return [...itens].sort((a, b) => ORDEM_ITENS.indexOf(a.id) - ORDEM_ITENS.indexOf(b.id))
}

/**
 * Modal "Prontidão para streaming" do card do Kloud Games.
 *
 * Somente leitura: o Hub lê serviço/processo/portas/hardware/disco e mede a
 * rede até um alvo escolhido. O IP manual vive só no estado deste componente —
 * não vai para store, armazenamento local, URL, nome de arquivo ou log. UDP é
 * sempre apresentado como não verificável e o encoder como inferência
 * ("A CONFIRMAR").
 */
export function StreamingReadinessModal({
  onClose,
  onOpenKloud,
  onOpenPanel,
  onOpenSettings,
  onToast
}: StreamingReadinessModalProps): JSX.Element {
  const [alvoTipo, setAlvoTipo] = useState<AlvoTipo>('gateway')
  const [ipCliente, setIpCliente] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [snapshot, setSnapshot] = useState<ProntidaoSnapshot | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [copiando, setCopiando] = useState<string | null>(null)

  const ipValido = alvoTipo === 'gateway' || isValidIpv4(ipCliente)
  const podeVerificar = !carregando && ipValido

  const verificar = useCallback(async (): Promise<void> => {
    if (alvoTipo === 'manual' && !isValidIpv4(ipCliente)) {
      setErro('Informe um IPv4 válido (quatro números de 0 a 255).')
      return
    }

    const alvo: ProntidaoAlvo =
      alvoTipo === 'manual' ? { tipo: 'manual', ip: ipCliente } : { tipo: 'gateway' }

    setCarregando(true)
    setErro(null)
    try {
      const [displayResult, checkResult] = await Promise.allSettled([
        window.api.getDisplayInfo(),
        window.api.prontidaoStreamingCheck({ alvo })
      ])

      let displayItem: ProntidaoItem
      if (displayResult.status === 'fulfilled') {
        const info: DisplayInfo = displayResult.value
        displayItem = avaliarDisplayStreaming(info.ok ? info.displays : [])
      } else {
        displayItem = avaliarDisplayStreaming([])
      }

      if (checkResult.status === 'fulfilled' && checkResult.value) {
        const base = checkResult.value
        const itens = ordenarItens([...base.itens, displayItem])
        setSnapshot({ ...base, itens, geral: resumirProntidao(itens) })
        setErro(base.error ?? null)
      } else {
        const base = comporSnapshot({
          supported: true,
          at: null,
          itens: [displayItem],
          alvoTipo: alvo.tipo,
          encoder: null,
          error: 'Não foi possível concluir a verificação de prontidão agora.'
        })
        setSnapshot(base)
        setErro(base.error ?? null)
      }
    } catch {
      setErro('Não foi possível concluir a verificação de prontidão agora.')
    } finally {
      setCarregando(false)
    }
  }, [alvoTipo, ipCliente])

  // Roda uma vez ao abrir. O ref evita reexecutar a cada tecla no campo manual.
  const verificarRef = useRef<() => Promise<void>>(async () => undefined)
  const verificarButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    verificarRef.current = verificar
    void verificarRef.current()
    verificarButtonRef.current?.focus()
    // Só na montagem: o foco inicial vai para "Verificar".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const copiarSugestao = async (item: ProntidaoItem): Promise<void> => {
    setCopiando(item.id)
    try {
      const texto = [item.titulo, item.motivo, item.acao].filter(Boolean).join('\n')
      const resultado = await window.api.copyText(texto)
      onToast?.(
        resultado.ok ? 'Sugestão copiada.' : 'Não foi possível copiar a sugestão.',
        resultado.ok ? 'success' : 'error'
      )
    } catch {
      onToast?.('Não foi possível copiar a sugestão.', 'error')
    } finally {
      setCopiando(null)
    }
  }

  const itens = snapshot?.itens ?? []
  const geral = snapshot?.geral ?? 'atencao'
  // Itens informativos (limitação permanente, ex.: UDP) não contam como
  // problema no resumo; continuam listados com o aviso próprio.
  const itensVerificaveis = itens.filter((item) => item.informativo !== true)
  const qtdAtencao = itensVerificaveis.filter((item) => item.status === 'atencao').length
  const qtdNaoVerificado = itensVerificaveis.filter(
    (item) => item.status === 'nao_verificado'
  ).length
  const qtdNaoPronto = itensVerificaveis.filter((item) => item.status === 'nao_pronto').length
  const qtdParaRevisar = qtdAtencao + qtdNaoVerificado

  const resumo = !snapshot
    ? 'Aguardando a primeira verificação…'
    : geral === 'pronto'
      ? 'Pronto para streaming.'
      : geral === 'nao_pronto'
        ? `Não pronto: ${qtdNaoPronto} ${qtdNaoPronto === 1 ? 'ponto crítico' : 'pontos críticos'}.`
        : `Atenção: ${qtdParaRevisar} ${qtdParaRevisar === 1 ? 'ponto' : 'pontos'} para revisar.`

  const resumoTone: BadgeTone = !snapshot
    ? 'neutral'
    : geral === 'pronto'
      ? 'success'
      : geral === 'nao_pronto'
        ? 'danger'
        : 'warning'
  const resumoBadge = !snapshot
    ? 'Verificando'
    : geral === 'pronto'
      ? 'Pronto'
      : geral === 'nao_pronto'
        ? 'Não pronto'
        : 'Atenção'

  const encoder = snapshot?.encoder ?? null
  const bitrate = snapshot?.bitrate ?? PRONTIDAO_BITRATE_REFERENCIA

  return (
    <Modal
      title="Prontidão para streaming"
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
          <Button
            ref={verificarButtonRef}
            variant="primary"
            onClick={() => void verificar()}
            disabled={!podeVerificar}
          >
            {carregando ? (
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <Wifi size={14} aria-hidden="true" />
            )}
            {carregando ? 'Verificando…' : 'Verificar de novo'}
          </Button>
        </>
      }
      onClose={onClose}
    >
      <div aria-busy={carregando} className="space-y-4">
        <section aria-labelledby="prontidao-alvo-titulo" className="space-y-2">
          <h3
            id="prontidao-alvo-titulo"
            className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-secondary"
          >
            Alvo da medição de rede
          </h3>
          <fieldset className="space-y-2" disabled={carregando}>
            <legend className="sr-only">Alvo da medição de rede</legend>
            <div className="flex items-start gap-2 rounded-control border border-[var(--border-subtle)] p-3 text-sm">
              <input
                id="prontidao-alvo-gateway"
                type="radio"
                name="prontidao-alvo"
                value="gateway"
                checked={alvoTipo === 'gateway'}
                onChange={() => setAlvoTipo('gateway')}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <label htmlFor="prontidao-alvo-gateway" className="cursor-pointer">
                <span className="font-semibold text-ink-primary">Usar gateway local</span>
                <span className="mt-0.5 block text-xs text-ink-tertiary">
                  Mede latência, jitter e perda até o roteador desta máquina.
                </span>
              </label>
            </div>
            <div className="flex items-start gap-2 rounded-control border border-[var(--border-subtle)] p-3 text-sm">
              <input
                id="prontidao-alvo-manual"
                type="radio"
                name="prontidao-alvo"
                value="manual"
                checked={alvoTipo === 'manual'}
                onChange={() => setAlvoTipo('manual')}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <label htmlFor="prontidao-alvo-manual" className="flex-1 cursor-pointer">
                <span className="font-semibold text-ink-primary">IP do cliente (manual)</span>
                <span className="mt-0.5 block text-xs text-ink-tertiary">
                  Somente IPv4. O IP fica apenas neste modal: não é salvo nem registrado.
                </span>
              </label>
            </div>
          </fieldset>

          {alvoTipo === 'manual' && (
            <div className="pl-6">
              <label
                htmlFor="prontidao-ip-cliente"
                className="mb-1 block text-xs font-semibold text-ink-secondary"
              >
                IPv4 do cliente
              </label>
              <Input
                id="prontidao-ip-cliente"
                value={ipCliente}
                onChange={(event) => setIpCliente(event.target.value.trim())}
                inputMode="numeric"
                autoComplete="off"
                placeholder="192.168.0.10"
                disabled={carregando}
                error={ipCliente.length > 0 && !isValidIpv4(ipCliente)}
                errorMessage={
                  ipCliente.length > 0 && !isValidIpv4(ipCliente)
                    ? 'Use apenas quatro números de 0 a 255, sem hostname, IPv6 ou barra.'
                    : undefined
                }
              />
            </div>
          )}
        </section>

        <section
          aria-labelledby="prontidao-resumo-titulo"
          className="rounded-card border border-[var(--border-subtle)] bg-surface-2 p-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={resumoTone}>{resumoBadge}</Badge>
            <h3 id="prontidao-resumo-titulo" className="text-sm font-semibold text-ink-primary">
              Resumo da prontidão
            </h3>
          </div>
          <p role="status" aria-live="polite" className="mt-2 text-sm text-ink-secondary">
            {resumo}
          </p>
          {snapshot && qtdNaoVerificado > 0 && (
            <p className="mt-1 text-xs text-ink-tertiary">
              {qtdNaoVerificado}{' '}
              {qtdNaoVerificado === 1 ? 'item não verificado' : 'itens não verificados'} — o Hub não
              presume sucesso.
            </p>
          )}
          {erro && (
            <p role="alert" className="mt-2 text-xs text-danger">
              {erro}
            </p>
          )}
        </section>

        <div className="rounded-control border border-warn-border bg-warn-bg p-3 text-xs text-ink-secondary">
          <p className="flex items-center gap-2 font-semibold text-warn">
            <AlertTriangle size={14} aria-hidden="true" />
            UDP não é verificável daqui
          </p>
          <p className="mt-1 leading-relaxed">
            O Hub nunca declara UDP aberto: serviço rodando + TCP aberto apenas sugerem que o
            firewall liberou o app. O vídeo, o áudio e o controle usam UDP 47998–48002.
          </p>
        </div>

        <section aria-labelledby="prontidao-itens-titulo">
          <h3
            id="prontidao-itens-titulo"
            className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-secondary"
          >
            Itens verificados
          </h3>
          {!snapshot && carregando && (
            <p className="mt-2 flex items-center gap-2 text-sm text-ink-tertiary">
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              Verificando serviço, portas, rede, hardware e disco…
            </p>
          )}
          {itens.length > 0 && (
            <ul className="mt-2 space-y-2">
              {itens.map((item) => {
                const meta = STATUS_META[item.status]
                return (
                  <li
                    key={item.id}
                    className="rounded-control border border-[var(--border-subtle)] bg-surface-2 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      <span className="text-sm font-semibold text-ink-primary">{item.titulo}</span>
                    </div>
                    {item.informativo && (
                      <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-tertiary">
                        Limitação desta versão — não verificável nesta versão.
                      </p>
                    )}
                    <p className="mt-1 text-xs leading-relaxed text-ink-secondary">{item.motivo}</p>
                    {item.acao && (
                      <p className="mt-1 text-xs leading-relaxed text-ink-tertiary">
                        Sugestão: {item.acao}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {item.id === 'processo' && (
                        <Button size="sm" variant="secondary" onClick={onOpenKloud}>
                          <Wifi size={12} aria-hidden="true" />
                          Abrir Kloud Games
                        </Button>
                      )}
                      {(item.id === 'portas_tcp' || item.id === 'portas_udp') && (
                        <Button size="sm" variant="secondary" onClick={onOpenPanel}>
                          <ExternalLink size={12} aria-hidden="true" />
                          Abrir painel
                        </Button>
                      )}
                      {(item.id === 'servico' || item.id === 'display') && (
                        <Button size="sm" variant="secondary" onClick={onOpenSettings}>
                          <Settings2 size={12} aria-hidden="true" />
                          Abrir Configurações
                        </Button>
                      )}
                      {item.acao && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={copiando !== null}
                          onClick={() => void copiarSugestao(item)}
                          aria-label={`Copiar sugestão de ${item.titulo}`}
                        >
                          <ClipboardCopy size={12} aria-hidden="true" />
                          Copiar sugestão
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="prontidao-bitrate-titulo" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Monitor size={14} className="text-ink-tertiary" aria-hidden="true" />
            <h3
              id="prontidao-bitrate-titulo"
              className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-secondary"
            >
              Bitrate de referência
            </h3>
            {encoder?.tipo ? (
              <Badge tone="accent">{encoder.tipo} (inferência)</Badge>
            ) : (
              <Badge tone="neutral">Encoder não identificado</Badge>
            )}
            <Badge tone="warning">A CONFIRMAR</Badge>
          </div>
          <p className="text-xs leading-relaxed text-ink-secondary">
            {encoder?.nota ??
              'A capacidade real do encoder não foi medida; o tipo é uma inferência pelo fabricante da GPU.'}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-ink-tertiary">
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Resolução
                  </th>
                  <th scope="col" className="py-1.5 font-semibold">
                    Faixa indicativa
                  </th>
                </tr>
              </thead>
              <tbody>
                {bitrate.map((faixa) => (
                  <tr
                    key={faixa.id}
                    className="border-b border-[var(--border-subtle)] last:border-0"
                  >
                    <td className="py-1.5 pr-3 font-semibold text-ink-primary">{faixa.rotulo}</td>
                    <td className="py-1.5 text-ink-secondary">
                      {faixa.minimoMbps}–{faixa.maximoMbps} Mbps
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-tertiary">
            Valores indicativos; a rede, o encoder e o jogo mandam — não é garantia.
          </p>
          {snapshot && !snapshot.supported && (
            <p className="text-xs text-warn">
              A verificação de prontidão só está disponível no Windows.
            </p>
          )}
        </section>

        <p className="text-[11px] leading-relaxed text-ink-tertiary">
          Verificação somente leitura: o Hub não altera firewall, serviço, resolução, bitrate nem
          qualquer configuração.
        </p>
      </div>
    </Modal>
  )
}
