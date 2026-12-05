import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  Globe,
  Loader2,
  Play,
  Router,
  Server,
  ShieldCheck,
  Undo2,
  Wifi
} from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { Badge, Button, Card, EmptyState } from './ui'
import type { RedeDnsBackup, RedeDnsResultado, RedeDnsStatus, RedeDnsTeste } from '../types'

function formatMs(valor: number | null): string {
  return valor === null ? '—' : `${valor.toLocaleString('pt-BR')} ms`
}

function formatPercent(valor: number | null): string {
  return valor === null ? '—' : `${Math.round(valor * 100)}%`
}

function nomeResolvedor(resultado: RedeDnsResultado): string {
  return resultado.id === 'atual' ? 'DNS atual do adaptador' : resultado.nome
}

interface CardsProps {
  teste: RedeDnsTeste | null
}

function ConnectionCards({ teste }: CardsProps): JSX.Element {
  const conexao = teste?.conexao ?? null
  const gateway = conexao?.gateway ?? null
  const internet = conexao?.internet ?? null
  const dns = conexao?.dns ?? null

  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card className="space-y-2 p-5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-tertiary">
            Gateway
          </span>
          <Router size={16} className="text-ink-tertiary" aria-hidden="true" />
        </div>
        <p className="truncate font-mono text-2xl font-bold tracking-tight text-ink-primary">
          {gateway?.endereco ?? '—'}
        </p>
        <p className="text-[11px] leading-relaxed text-ink-secondary">
          {gateway
            ? `Latência ${formatMs(gateway.latenciaMs)} · perda ${formatPercent(gateway.perdaPercent)} · jitter ${formatMs(gateway.jitterMs)}`
            : 'Sem gateway padrão detectado.'}
        </p>
      </Card>

      <Card className="space-y-2 p-5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-tertiary">
            Internet
          </span>
          <Wifi size={16} className="text-ink-tertiary" aria-hidden="true" />
        </div>
        <p className="text-2xl font-bold tracking-tight text-ink-primary">
          {formatMs(internet?.latenciaMs ?? null)}
        </p>
        <p className="text-[11px] leading-relaxed text-ink-secondary">
          {internet
            ? `Perda ${formatPercent(internet.perdaPercent)} em ${internet.amostras} conexões TCP neutras (1.1.1.1 e 8.8.8.8).`
            : 'Teste ainda não executado.'}
        </p>
      </Card>

      <Card className="space-y-2 p-5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-tertiary">
            DNS
          </span>
          <Server size={16} className="text-ink-tertiary" aria-hidden="true" />
        </div>
        <p className="text-2xl font-bold tracking-tight text-ink-primary">
          {formatMs(dns?.medianaMs ?? null)}
        </p>
        <p className="text-[11px] leading-relaxed text-ink-secondary">
          {dns
            ? `${dns.provedor} · p95 ${formatMs(dns.p95Ms)} · sucesso ${formatPercent(dns.sucesso)}`
            : 'Nenhum resolvedor respondeu no teste.'}
        </p>
      </Card>
    </div>
  )
}

interface RankingProps {
  ranking: RedeDnsResultado[] | null
  melhor: string | null
}

function RankingTable({ ranking, melhor }: RankingProps): JSX.Element {
  return (
    <Card className="space-y-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink-primary">Ranking de resolvedores</h3>
          <p className="text-[11px] text-ink-secondary">
            {ranking
              ? 'Ordenado por taxa de sucesso e, depois, pela menor mediana.'
              : 'Clique em Testar para medir Cloudflare, Google, Quad9, OpenDNS e o DNS atual.'}
          </p>
        </div>
        <Badge tone="accent">Menor mediana vence</Badge>
      </div>

      {ranking ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="text-[10px] uppercase tracking-wider text-ink-tertiary">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-semibold">
                  Provedor
                </th>
                <th scope="col" className="py-1.5 pr-3 font-semibold">
                  IPs
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                  Mediana
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                  p95
                </th>
                <th scope="col" className="py-1.5 text-right font-semibold">
                  Sucesso
                </th>
              </tr>
            </thead>
            <tbody>
              {ranking.map((resultado) => {
                const melhorLinha = resultado.id === melhor
                const semSucesso = resultado.sucesso <= 0 || resultado.medianaMs === null
                return (
                  <tr
                    key={resultado.id}
                    className={`border-t border-[var(--border-subtle)] ${
                      melhorLinha ? 'bg-accent-muted/40' : ''
                    }`}
                  >
                    <td className="py-2 pr-3">
                      <span className="flex flex-wrap items-center gap-1.5 font-semibold text-ink-primary">
                        {nomeResolvedor(resultado)}
                        {resultado.id === 'atual' && <Badge>Atual</Badge>}
                        {melhorLinha && <Badge tone="success">Melhor</Badge>}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-ink-secondary">
                      {resultado.servidores.length > 0 ? resultado.servidores.join(', ') : '—'}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-ink-primary">
                      {semSucesso ? '—' : formatMs(resultado.medianaMs)}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-ink-secondary">
                      {semSucesso ? '—' : formatMs(resultado.p95Ms)}
                    </td>
                    <td
                      className={`py-2 text-right font-mono ${
                        semSucesso ? 'text-danger' : 'text-ink-secondary'
                      }`}
                    >
                      {formatPercent(resultado.sucesso)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={Server}
          tone="muted"
          title="Nenhuma medição ainda"
          hint="O teste consulta apenas example.com, cloudflare.com e wikipedia.org."
          className="border-dashed p-8"
        />
      )}

      <p className="text-[10px] leading-relaxed text-ink-tertiary">
        Mediana de 9 consultas por resolvedor (3 domínios neutros × 3 amostras), timeout de 2 s
        cada. Candidatos sem nenhuma resposta aparecem por último, sem número inventado.
      </p>
    </Card>
  )
}

interface AdaptersProps {
  status: RedeDnsStatus
}

function AdaptersCard({ status }: AdaptersProps): JSX.Element {
  const fisicos = status.adapters.filter((adapter) => !adapter.virtual)
  const virtuais = status.adapters.filter((adapter) => adapter.virtual)

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h3 className="text-sm font-semibold text-ink-primary">DNS atual por adaptador</h3>
        <p className="text-[11px] text-ink-secondary">
          Adaptadores físicos podem receber o DNS escolhido. Virtuais são ignorados.
        </p>
      </div>

      {fisicos.length === 0 ? (
        <p className="text-[11px] text-ink-tertiary">Nenhum adaptador físico encontrado.</p>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {fisicos.map((adapter) => (
            <li
              key={adapter.index}
              className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] font-semibold text-ink-primary">
                  {adapter.alias}{' '}
                  <span className="font-normal text-ink-tertiary">#{adapter.index}</span>
                </p>
                {adapter.descricao && (
                  <p className="truncate text-[10px] text-ink-tertiary">{adapter.descricao}</p>
                )}
              </div>
              <code className="shrink-0 font-mono text-[10px] text-ink-secondary">
                {adapter.enderecos.length > 0 ? adapter.enderecos.join(', ') : 'Automático (DHCP)'}
              </code>
            </li>
          ))}
        </ul>
      )}

      {virtuais.length > 0 && (
        <div className="space-y-1 border-t border-[var(--border-subtle)] pt-3">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
            Ignorados ({virtuais.length})
          </p>
          <ul className="space-y-1">
            {virtuais.map((adapter) => (
              <li key={adapter.index} className="text-[10px] leading-relaxed text-ink-tertiary">
                <span className="font-semibold">{adapter.alias}</span> —{' '}
                {adapter.motivoIgnorado ?? 'adaptador virtual'} (nunca recebe alteração de DNS)
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

interface ControlsProps {
  status: RedeDnsStatus
  teste: RedeDnsTeste | null
  selectedIndex: number | null
  onSelectIndex: (index: number) => void
  testing: boolean
  applying: boolean
  undoing: boolean
  canApply: boolean
  melhorNome: string | null
  onTest: () => void
  onApply: () => void
  onUndo: (backup: RedeDnsBackup) => void
}

function ControlsCard({
  status,
  teste,
  selectedIndex,
  onSelectIndex,
  testing,
  applying,
  undoing,
  canApply,
  melhorNome,
  onTest,
  onApply,
  onUndo
}: ControlsProps): JSX.Element {
  const fisicos = status.adapters.filter((adapter) => !adapter.virtual)
  const selecionado = fisicos.find((adapter) => adapter.index === selectedIndex) ?? null

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-ink-primary">Aplicar o melhor DNS</h3>
          <p className="text-[11px] text-ink-secondary">
            O Hub usa um único pedido de administrador e guarda o DNS atual para desfazer.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="md" onClick={onTest} disabled={testing || applying}>
            {testing ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Testando… (até 45 s)
              </>
            ) : (
              <>
                <Play size={14} aria-hidden="true" />
                Testar
              </>
            )}
          </Button>

          <Button variant="primary" size="md" onClick={onApply} disabled={!canApply || applying}>
            {applying ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Aplicando…
              </>
            ) : (
              <>
                <ShieldCheck size={14} aria-hidden="true" />
                Usar melhor DNS
              </>
            )}
          </Button>

          {status.backup && (
            <Button
              variant="ghost"
              size="md"
              onClick={() => onUndo(status.backup as RedeDnsBackup)}
              disabled={undoing || applying}
            >
              {undoing ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Undo2 size={14} aria-hidden="true" />
              )}
              Desfazer
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3 sm:flex-row sm:items-center sm:justify-between">
        {fisicos.length > 1 ? (
          <label className="flex items-center gap-2 text-[11px] text-ink-secondary">
            <span className="font-semibold">Adaptador</span>
            <select
              value={selectedIndex ?? ''}
              onChange={(event) => onSelectIndex(Number(event.target.value))}
              disabled={testing || applying}
              className="h-9 rounded-control border border-[var(--border-strong)] bg-surface-2 px-3 text-xs text-ink-primary disabled:opacity-50"
            >
              {fisicos.map((adapter) => (
                <option key={adapter.index} value={adapter.index}>
                  {adapter.alias} (#{adapter.index})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-[11px] text-ink-secondary">
            Adaptador:{' '}
            <span className="font-semibold text-ink-primary">
              {selecionado ? `${selecionado.alias} (#${selecionado.index})` : '—'}
            </span>
          </p>
        )}

        {teste?.melhor === 'atual' && (
          <Badge tone="success">O DNS atual já é o melhor no teste</Badge>
        )}
        {canApply && melhorNome && teste?.melhor !== 'atual' && (
          <Badge tone="accent">Aplicar {melhorNome}</Badge>
        )}
      </div>

      {status.backup && (
        <p className="text-[10px] leading-relaxed text-ink-tertiary">
          Backup disponível: {status.backup.adapterAlias} (#{status.backup.adapterIndex}) ·{' '}
          {status.backup.servers.length > 0
            ? status.backup.servers.join(', ')
            : 'automático (DHCP)'}{' '}
          · salvo em {new Date(status.backup.at).toLocaleString('pt-BR')}
        </p>
      )}

      <p className="flex items-start gap-2 text-[10px] leading-relaxed text-ink-tertiary">
        <ShieldCheck size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
        Alterar o DNS pede permissão de administrador (UAC) uma única vez. Se você cancelar, nada
        muda; se o Windows recusar, o backup é descartado e a mensagem explica o motivo.
      </p>
    </Card>
  )
}

export function PcRedeDns(): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const [status, setStatus] = useState<RedeDnsStatus | null>(null)
  const [teste, setTeste] = useState<RedeDnsTeste | null>(null)
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [testing, setTesting] = useState(false)
  const [applying, setApplying] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadStatus = useCallback(async (): Promise<void> => {
    try {
      const resultado = await window.api.redeDnsStatus()
      if (!mountedRef.current) return
      setStatus(resultado)
      setSelectedIndex((anterior) => {
        if (
          anterior !== null &&
          resultado.adapters.some((adapter) => adapter.index === anterior && !adapter.virtual)
        ) {
          return anterior
        }
        const primeiro = resultado.adapters.find((adapter) => !adapter.virtual)
        return primeiro ? primeiro.index : null
      })
      if (resultado.error) setError(resultado.error)
    } catch {
      if (mountedRef.current) {
        setError('Não foi possível ler a configuração de rede. Tente novamente.')
      }
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // Leitura inicial: sincroniza o estado da aba com o main ao montar.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStatus()
  }, [loadStatus])

  const fisicos = status?.adapters.filter((adapter) => !adapter.virtual) ?? []
  const selecionado = fisicos.find((adapter) => adapter.index === selectedIndex) ?? null
  const melhorResultado = teste?.ranking.find((item) => item.id === teste.melhor) ?? null
  const canApply =
    !!status?.supported &&
    !!selecionado &&
    !!melhorResultado &&
    teste?.melhor !== 'atual' &&
    !testing &&
    !applying &&
    !undoing

  const runTest = async (): Promise<void> => {
    if (testing || applying) return
    setTesting(true)
    setError(null)
    setAviso(null)
    try {
      const resultado = await window.api.redeDnsTest()
      if (!mountedRef.current) return
      setTeste(resultado)
      setSelectedIndex((anterior) => anterior ?? resultado.principal)
      if (resultado.error) setError(resultado.error)
    } catch {
      if (mountedRef.current) {
        setError('O teste de conexão falhou. Verifique a rede e tente novamente.')
      }
    } finally {
      if (mountedRef.current) setTesting(false)
    }
  }

  const runApply = async (): Promise<void> => {
    if (!canApply || !selecionado || !melhorResultado) return
    setApplying(true)
    setError(null)
    setAviso(null)
    try {
      const resultado = await window.api.redeDnsApply({
        adapterIndex: selecionado.index,
        servers: melhorResultado.servidores
      })
      await loadStatus()
      if (!mountedRef.current) return
      if (resultado.success) {
        setAviso(
          `DNS ${melhorResultado.nome} aplicado em ${selecionado.alias}. Se algo não funcionar, use Desfazer.`
        )
      } else {
        setError(resultado.error ?? 'Não foi possível aplicar o DNS escolhido.')
      }
    } catch {
      if (mountedRef.current) {
        setError('Não foi possível aplicar o DNS. Tente novamente.')
      }
    } finally {
      if (mountedRef.current) setApplying(false)
    }
  }

  const runUndo = async (backup: RedeDnsBackup): Promise<void> => {
    if (undoing || applying) return
    setUndoing(true)
    setError(null)
    setAviso(null)
    try {
      const resultado = await window.api.redeDnsUndo()
      await loadStatus()
      if (!mountedRef.current) return
      if (resultado.success) {
        setAviso(
          resultado.error ??
            `Configuração anterior restaurada em ${backup.adapterAlias}. O backup foi limpo.`
        )
      } else {
        setError(resultado.error ?? 'Não foi possível restaurar o DNS anterior.')
      }
    } catch {
      if (mountedRef.current) {
        setError('Não foi possível desfazer a alteração de DNS. Tente novamente.')
      }
    } finally {
      if (mountedRef.current) setUndoing(false)
    }
  }

  if (loading) {
    return (
      <Card className="flex items-center justify-center gap-2 p-8 text-[12px] text-ink-secondary">
        <Loader2 size={16} className="animate-spin" aria-hidden="true" />
        Lendo adaptadores de rede…
      </Card>
    )
  }

  if (status && !status.supported) {
    return (
      <Card className="flex items-start gap-3 border-warn-border bg-warn-bg p-5">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-[13px] font-semibold text-ink-primary">
            Rede e DNS só está disponível no Windows
          </p>
          <p className="text-[11px] leading-relaxed text-ink-secondary">
            O Hub precisa das APIs de rede do Windows para medir gateway, Internet e DNS.
          </p>
        </div>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted text-accent">
              <Globe size={20} aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              <h3 className="text-lg font-semibold tracking-tight text-ink-primary">Rede e DNS</h3>
              <p className="text-[12px] text-ink-secondary">
                Teste a conexão e escolha o resolvedor DNS mais rápido para este PC
              </p>
            </div>
          </div>
          {teste?.at && (
            <p className="text-[10px] text-ink-tertiary">
              Teste de {new Date(teste.at).toLocaleString('pt-BR')}
            </p>
          )}
        </Card>
      </motion.div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-card border border-danger-border bg-danger-bg p-4"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
          <p className="text-[11px] leading-relaxed text-ink-secondary">{error}</p>
        </div>
      )}

      {aviso && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-card border border-success-border bg-success-bg p-4"
        >
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
          <p className="text-[11px] leading-relaxed text-ink-secondary">{aviso}</p>
        </div>
      )}

      {status && fisicos.length === 0 ? (
        <EmptyState
          icon={Globe}
          tone="muted"
          title="Nenhum adaptador físico encontrado"
          hint="Conecte um cabo ou Wi-Fi e clique em Testar. Adaptadores virtuais nunca recebem DNS."
        />
      ) : (
        <>
          {status && (
            <ControlsCard
              status={status}
              teste={teste}
              selectedIndex={selectedIndex}
              onSelectIndex={setSelectedIndex}
              testing={testing}
              applying={applying}
              undoing={undoing}
              canApply={canApply}
              melhorNome={melhorResultado ? nomeResolvedor(melhorResultado) : null}
              onTest={() => void runTest()}
              onApply={() => void runApply()}
              onUndo={(backup) => void runUndo(backup)}
            />
          )}

          <ConnectionCards teste={teste} />
          <RankingTable ranking={teste?.ranking ?? null} melhor={teste?.melhor ?? null} />
          {status && <AdaptersCard status={status} />}
        </>
      )}

      <Card className="space-y-2 border-[var(--border-subtle)] p-5">
        <p className="text-[10px] font-semibold uppercase tracking-widest text-ink-tertiary">
          Privacidade
        </p>
        <p className="text-[11px] leading-relaxed text-ink-secondary">
          O teste consulta só domínios neutros (<code>example.com</code>,{' '}
          <code>cloudflare.com</code> e <code>wikipedia.org</code>) para medir tempo de resposta.
          Nenhum domínio seu, histórico ou URL é lido, logado ou enviado. Depois de aplicar, apenas
          as consultas normais do sistema passam pelo provedor escolhido — nada além disso sai da
          máquina por causa do Hub.
        </p>
        <p className="text-[10px] leading-relaxed text-ink-tertiary">
          O backup do DNS anterior é local (electron-store) e só existe enquanto você pode desfazer.
          Adaptadores ZeroTier/Hyper-V/VPN são listados como ignorados e nunca recebem alteração,
          para não quebrar o acesso remoto nem o Kloud Games.
        </p>
      </Card>
    </div>
  )
}
