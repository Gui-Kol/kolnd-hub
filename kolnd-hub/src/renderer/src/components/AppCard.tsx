import { motion } from 'framer-motion'
import {
  Play,
  Square,
  ExternalLink,
  Globe2,
  HelpCircle,
  KeyRound,
  Loader2,
  ClipboardCopy,
  Activity
} from 'lucide-react'
import { AppConfig, AppState } from '../types'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { zeroTierBadge } from '../lib/remoteAccess'
import { appWarning } from '../lib/appWarnings'
import { GEMINI_API_KEY_URL } from '../lib/geminiKey'
import type { ZeroTierInfo } from '../../../shared/remote'
import { Badge, Button, IconButton, AppIcon } from './ui'

/** Controles de modo remoto injetados apenas no card do Kloud Games. */
export interface RemoteControls {
  enabled: boolean
  /** true enquanto o estado (modo/endereço) está sendo lido do main. */
  loading: boolean
  /** true durante o toggle (desabilita os botões). */
  busy: boolean
  /** true enquanto instala o ZeroTier automaticamente (D3). */
  installing: boolean
  /** IP atribuído pela rede ZeroTier para o Moonlight; null quando não conectado. */
  address: string | null
  /** Estado do serviço/GUI para o selo Aberto/Fechado. */
  zerotier: ZeroTierInfo | null
  onToggle: () => void
  onCopyAddress: () => void
  onHelp: () => void
}

interface AppCardProps {
  app: AppConfig
  state?: AppState
  onLaunch: () => void
  onStop: () => void
  onClick: () => void
  delay: number
  remote?: RemoteControls
  /** Abre o modal "Prontidão para streaming" (somente card do Kloud Games). */
  readiness?: { onOpen: () => void }
  /** Nome da tabela personalizada para o selo (substitui CUSTOM-…). */
  badgeLabel?: string
  /** Abre o modal "Sobre a ferramenta" (botão ?) sem abrir o detalhe. */
  onHelp: () => void
}

// Categorias mapeadas para tons do Badge (13-13.8): ai→accent, demais→neutro.
// Nada de cor por marca (neon/playstation/kloud saíram na 13.4/13.6).
const categoryBadge: Record<string, { label: string; tone: 'accent' | 'neutral' }> = {
  ai: { label: 'IA', tone: 'accent' },
  gaming: { label: 'JOGO', tone: 'neutral' },
  streaming: { label: 'STREAM', tone: 'neutral' },
  dev: { label: 'DEV', tone: 'neutral' }
}

export function AppCard({
  app,
  state,
  onLaunch,
  onStop,
  onClick,
  delay,
  remote,
  readiness,
  badgeLabel,
  onHelp
}: AppCardProps): JSX.Element {
  const isRunning = state?.status === 'running'
  const isStopping = state?.stopping === true
  const isError = state?.status === 'error'
  const isBackground = state?.source === 'background'
  // Movimento decorativo (entrada com stagger, tap) some com reduce.
  const reduced = useReducedMotion()

  const category = categoryBadge[app.category]
  const badge: { label: string; tone: 'accent' | 'neutral' } = {
    // Tabelas personalizadas passam o nome pelo Dashboard; sem ele o id fica
    // como fallback (o selo é uppercase pelo próprio Badge).
    label: badgeLabel ?? category?.label ?? app.category.toUpperCase(),
    tone: category?.tone ?? 'neutral'
  }

  const statusLabel = isStopping
    ? 'Parando'
    : isBackground
      ? 'Ativo'
      : isRunning
        ? 'Executando'
        : isError
          ? 'Erro'
          : 'Parado'

  const statusDot = isStopping
    ? 'bg-warn animate-pulse motion-reduce:animate-none'
    : isRunning
      ? 'bg-success animate-pulse motion-reduce:animate-none'
      : isError
        ? 'bg-danger'
        : 'bg-ink-tertiary'
  const statusText = isStopping
    ? 'text-warn'
    : isRunning
      ? 'text-success'
      : isError
        ? 'text-danger'
        : 'text-ink-tertiary'
  const powerBadge = remote?.zerotier ? zeroTierBadge(remote.zerotier) : null
  // Alerta de app em desenvolvimento (tooltip nativo via title).
  const warning = appWarning(app.id)

  return (
    <motion.div
      {...entranceProps(reduced, { y: 20, scale: 0.95 }, { delay, duration: 0.5, ease: 'easeOut' })}
      whileTap={reduced ? undefined : { scale: 0.99 }}
      className="group relative flex cursor-pointer flex-col items-center gap-3 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-5 pt-12 text-center shadow-elevation-1 transition-all duration-2 ease-standard hover:border-[var(--accent-border)] hover:bg-surface-2 hover:shadow-elevation-2"
      data-testid="app-card"
    >
      {/* Overlay de abertura do detalhe: um <button> real cobre o card em vez de
          role="button" na raiz, para não aninhar controles interativos dentro de
          outro elemento interativo (HTML inválido e foco confuso no leitor de tela). */}
      <button
        type="button"
        onClick={onClick}
        aria-label={`${app.name} — ${
          isStopping ? 'parando' : isRunning ? 'em execução' : isError ? 'com erro' : 'parado'
        }. Abrir detalhes`}
        className="absolute inset-0 z-0 rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-border"
      />

      {/* Tag da categoria (canto superior-esquerdo) */}
      <div className="absolute left-4 top-4 z-10">
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>

      {/* Ajuda da ferramenta (canto superior-direito) — não abre o detalhe */}
      <div className="absolute right-3 top-3 z-10">
        <IconButton
          variant="ghost"
          size="sm"
          data-testid="app-help"
          title={`Sobre ${app.name}`}
          aria-label={`Sobre ${app.name}`}
          onClick={(e) => {
            e.stopPropagation()
            onHelp()
          }}
        >
          <HelpCircle size={16} aria-hidden="true" />
        </IconButton>
      </div>

      {/* Ícone grande centralizado (visual da Biblioteca) */}
      <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-control border border-[var(--border-subtle)] bg-surface-2 text-4xl transition-transform duration-2 ease-standard group-hover:scale-105">
        <AppIcon
          icon={app.icon}
          alt={`Ícone de ${app.name}`}
          imgClassName="h-full w-full object-contain"
        />
      </div>

      {/* Nome (único h3 do card) + aviso eventual ao lado */}
      <div className="flex w-full items-start justify-center gap-1.5">
        <h3 className="line-clamp-2 text-base font-semibold tracking-tight text-ink-primary">
          {app.name}
        </h3>
        {warning && (
          <span
            className="mt-0.5 flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-pill border border-warn-border bg-warn-bg text-[10px] font-bold leading-none text-warn"
            title={warning}
            aria-label={warning}
            data-testid="app-warning"
          >
            !
          </span>
        )}
      </div>

      {/* Status centralizado */}
      <div className="flex items-center gap-1.5">
        <div className={`h-2 w-2 rounded-pill transition-colors ${statusDot}`} />
        <span
          className={`text-[10px] font-bold uppercase tracking-wider ${statusText}`}
          title={isBackground ? 'Rodando em segundo plano' : undefined}
        >
          {statusLabel}
        </span>
      </div>

      {/* Descrição */}
      <p className="line-clamp-2 w-full text-[11px] font-medium leading-relaxed text-ink-secondary">
        {app.description}
      </p>

      {/* Tags (neutras, tokenizadas, centralizadas) */}
      <div className="flex flex-wrap items-center justify-center gap-2">
        {app.tags.map((tag) => (
          <span
            key={tag}
            className="rounded-pill border border-[var(--border-subtle)] px-2 py-0.5 text-[9px] font-semibold text-ink-secondary"
          >
            {tag}
          </span>
        ))}
      </div>

      {/* Barra de ação — margin-top auto empurra para o rodapé do card.
          `relative z-10` mantém os controles acima do overlay de abertura. */}
      <div className="relative z-10 mt-auto w-full">
        {/* Atalho da API Key (só Absolem): abre o AI Studio sem iniciar o app */}
        {app.id === 'absolem' && (
          <Button
            variant="secondary"
            size="sm"
            className="mb-2 w-full"
            title="Abrir a página de chaves de API do Google AI Studio"
            aria-label="Obter API Key do Gemini no Google AI Studio"
            onClick={(e) => {
              e.stopPropagation()
              void window.api.openExternal(GEMINI_API_KEY_URL)
            }}
          >
            <KeyRound size={12} aria-hidden="true" />
            Obter API Key
          </Button>
        )}

        {/* Atalho URL (app com interface web, só enquanto rodando) */}
        {app.url && isRunning && (
          <div className="mb-2 flex justify-end">
            <IconButton
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation()
                window.api.openExternal(app.url!)
              }}
              className="opacity-0 transition-opacity duration-2 focus-visible:opacity-100 group-hover:opacity-100"
              title="Abrir no navegador"
              aria-label="Abrir no navegador"
            >
              <ExternalLink size={14} aria-hidden="true" />
            </IconButton>
          </div>
        )}

        {/* Modo remoto (só Kloud Games): toggle + ajuda de pareamento. */}
        {remote && (
          <>
            <div className="mb-2 flex items-center gap-2">
              <Button
                variant={remote.enabled ? 'primary' : 'secondary'}
                size="sm"
                className="flex-1"
                aria-pressed={remote.enabled}
                disabled={remote.busy || remote.loading || remote.installing}
                title={
                  remote.installing
                    ? 'Instalando o ZeroTier — aguarde…'
                    : remote.enabled
                      ? 'Desativar o modo remoto do Hub (não desliga o ZeroTier)'
                      : 'Ativar o modo remoto (requer ZeroTier conectado)'
                }
                onClick={(e) => {
                  e.stopPropagation()
                  remote.onToggle()
                }}
              >
                {remote.busy || remote.installing ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Globe2 size={12} aria-hidden="true" />
                )}
                {remote.installing
                  ? 'Instalando ZeroTier…'
                  : remote.enabled
                    ? 'Remoto ativo'
                    : 'Modo remoto'}
              </Button>
              <IconButton
                variant="ghost"
                size="sm"
                title="Como conectar no Moonlight (local e remoto)"
                aria-label="Como conectar no Moonlight (local e remoto)"
                onClick={(e) => {
                  e.stopPropagation()
                  remote.onHelp()
                }}
              >
                <HelpCircle size={15} aria-hidden="true" />
              </IconButton>
            </div>

            {remote.enabled && (powerBadge || remote.address) && (
              <div className="mb-2 flex items-center justify-between gap-2">
                {powerBadge ? <Badge tone={powerBadge.tone}>{powerBadge.label}</Badge> : <span />}
                {remote.address && (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    title="Copiar IP do ZeroTier"
                    aria-label="Copiar IP do ZeroTier"
                    onClick={(e) => {
                      e.stopPropagation()
                      remote.onCopyAddress()
                    }}
                  >
                    <ClipboardCopy size={14} aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            )}
            {remote.enabled && remote.address && (
              <p
                className="mb-2 flex items-center gap-1.5 truncate text-[10px] text-ink-tertiary"
                title={remote.address}
              >
                Moonlight:
                <code className="truncate font-mono text-[11px] font-semibold text-accent">
                  {remote.address}
                </code>
              </p>
            )}
            {remote.enabled && !remote.address && !remote.loading && (
              <p className="mb-2 text-[10px] leading-snug text-warn">
                ZeroTier desconectado — abra o ZeroTier para receber conexões.
              </p>
            )}
          </>
        )}

        {/* Prontidão para streaming (só Kloud Games): abre o modal sem abrir o detalhe. */}
        {readiness && (
          <Button
            variant="secondary"
            size="sm"
            className="mb-2 w-full"
            aria-label="Abrir prontidão para streaming do Kloud Games"
            title="Verificar o que costuma impedir uma sessão Moonlight de funcionar bem"
            onClick={(e) => {
              e.stopPropagation()
              readiness.onOpen()
            }}
          >
            <Activity size={12} aria-hidden="true" />
            Prontidão para streaming
          </Button>
        )}

        <Button
          variant={isRunning || isStopping ? 'danger' : 'primary'}
          size="md"
          className="w-full"
          disabled={isStopping}
          onClick={(e) => {
            e.stopPropagation()
            if (isStopping) return
            if (isRunning) {
              onStop()
            } else {
              onLaunch()
            }
          }}
        >
          {isStopping ? (
            <>
              <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Parando…
            </>
          ) : isRunning ? (
            <>
              <Square size={14} aria-hidden="true" /> Parar
            </>
          ) : (
            <>
              <Play size={14} aria-hidden="true" /> Iniciar
            </>
          )}
        </Button>
      </div>
    </motion.div>
  )
}
