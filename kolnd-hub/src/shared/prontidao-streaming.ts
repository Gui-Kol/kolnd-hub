// Prontidão para streaming do Kloud Games (Moonlight).
//
// FRONTEIRA: importável por `main/`, `preload/` e `renderer/` — só tipos,
// constantes e lógica PURA. Quem sonda a máquina é o main; aqui nada abre
// socket, executa processo ou toca no disco.
//
// Regra central: ausência de dado NUNCA vira `ok`. Falha/timeout vira
// `nao_verificado` com motivo, e o selo geral trata não verificado como
// atenção — um "pronto" com item não verificado seria mentira. UDP não se
// conecta, então nunca é declarado aberto por aqui.

import type { DisplayDescriptor } from './display'
import type { HwGpuVendor } from './hwmon'
import { isValidIpv4 } from './redeDns'
import { KLOUD_TCP_PORTS } from './remote'

export type ProntidaoStatus = 'ok' | 'atencao' | 'nao_pronto' | 'nao_verificado'

export type ProntidaoGeral = 'pronto' | 'atencao' | 'nao_pronto'

export type ProntidaoItemId =
  | 'servico'
  | 'processo'
  | 'portas_tcp'
  | 'portas_udp'
  | 'encoder'
  | 'display'
  | 'rede'
  | 'disco'
  | 'temperatura'

export type ProntidaoAlvoTipo = 'gateway' | 'manual'

export interface ProntidaoItem {
  id: ProntidaoItemId
  titulo: string
  status: ProntidaoStatus
  motivo: string
  /** Sugestão curta do que fazer; a UI decide quais botões oferecer. */
  acao?: string
  /**
   * Limitação permanente da versão (ex.: UDP não se conecta). O item continua
   * listado, mas NÃO altera o selo geral: não é falha de leitura nem problema.
   */
  informativo?: boolean
}

export interface ProntidaoRedeResumo {
  enviados: number
  recebidos: number
  perdaPercent: number | null
  latenciaMediaMs: number | null
  jitterMs: number | null
}

export type ProntidaoEncoderTipo = 'NVENC' | 'AMF' | 'QSV'

/** Encoder inferido pelo fabricante — nunca uma capacidade medida. */
export interface ProntidaoEncoderInferencia {
  tipo: ProntidaoEncoderTipo | null
  /** true quando o tipo veio do fabricante da GPU; capacidade segue A CONFIRMAR. */
  inferido: boolean
  nota: string
}

export interface ProntidaoBitrateFaixa {
  id: '1080p60' | '1440p60' | '4k60'
  rotulo: string
  minimoMbps: number
  maximoMbps: number
}

export interface ProntidaoSnapshot {
  supported: boolean
  at: string | null
  itens: ProntidaoItem[]
  geral: ProntidaoGeral
  alvoTipo: ProntidaoAlvoTipo | null
  encoder: ProntidaoEncoderInferencia | null
  bitrate: readonly ProntidaoBitrateFaixa[]
  error?: string
}

export type ProntidaoAlvo = { tipo: 'gateway' } | { tipo: 'manual'; ip: string }

export interface ProntidaoCheckParams {
  alvo?: ProntidaoAlvo
}

/** Estado do serviço lido por código (`[int]$Status`), nunca por rótulo localizado. */
export type ProntidaoServiceEstado =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'stopping'
  | 'continuing'
  | 'pausing'
  | 'paused'
  | 'missing'
  | 'unknown'

/** Resumo de hardware necessário para encoder + temperatura (sem dados pessoais). */
export interface ProntidaoGpuResumo {
  vendor: HwGpuVendor | null
  model?: string | null
}

export const PRONTIDAO_TCP_PORTS = KLOUD_TCP_PORTS

/** Portas UDP reais do vídeo/áudio/controle (ver `shared/remote.ts`). */
export const PRONTIDAO_UDP_PORTS = [47998, 47999, 48000, 48001, 48002] as const

export const PRONTIDAO_SERVICE_TIMEOUT_MS = 5_000
export const PRONTIDAO_TCP_TIMEOUT_MS = 1_500
export const PRONTIDAO_GATEWAY_TIMEOUT_MS = 6_000
export const PRONTIDAO_PING_TIMEOUT_MS = 8_000
export const PRONTIDAO_HW_TIMEOUT_MS = 6_000
export const PRONTIDAO_DISK_TIMEOUT_MS = 5_000

export const PRONTIDAO_REDE_LATENCIA_ATENCAO_MS = 30
export const PRONTIDAO_REDE_JITTER_ATENCAO_MS = 10
export const PRONTIDAO_REDE_PERDA_ATENCAO_PERCENT = 1

export const PRONTIDAO_DISCO_LIVRE_ATENCAO_PERCENT = 10
export const PRONTIDAO_TEMP_ATENCAO_C = 85
export const PRONTIDAO_TEMP_NAO_PRONTO_C = 95

/** Referência indicativa; a rede, o encoder e o jogo mandam. Não é garantia. */
export const PRONTIDAO_BITRATE_REFERENCIA: readonly ProntidaoBitrateFaixa[] = [
  { id: '1080p60', rotulo: '1080p60', minimoMbps: 10, maximoMbps: 20 },
  { id: '1440p60', rotulo: '1440p60', minimoMbps: 20, maximoMbps: 35 },
  { id: '4k60', rotulo: '4K60', minimoMbps: 40, maximoMbps: 80 }
]

const TITULOS: Record<ProntidaoItemId, string> = {
  servico: 'Serviço do Kloud Games',
  processo: 'Processo do Kloud Games',
  portas_tcp: 'Portas TCP',
  portas_udp: 'Portas UDP (vídeo/áudio/controle)',
  encoder: 'Encoder de vídeo',
  display: 'Monitor principal',
  rede: 'Latência, jitter e perda',
  disco: 'Espaço no disco do sistema',
  temperatura: 'Temperatura de CPU/GPU'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function item(
  id: ProntidaoItemId,
  status: ProntidaoStatus,
  motivo: string,
  acao?: string
): ProntidaoItem {
  return { id, titulo: TITULOS[id], status, motivo, ...(acao ? { acao } : {}) }
}

/** Título pt-BR de um item, para o main montar itens de falha sem duplicar texto. */
export function tituloProntidaoItem(id: ProntidaoItemId): string {
  return TITULOS[id]
}

function numero(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10)
}

/** Lê o literal fixo `MISSING` ou um inteiro 1–7; qualquer outra coisa é `unknown`. */
export function parseServiceStatusOutput(stdout: string): ProntidaoServiceEstado {
  if (typeof stdout !== 'string') return 'unknown'
  const text = stdout.replace(/^\uFEFF/, '').trim()
  if (text === 'MISSING') return 'missing'
  switch (text) {
    case '1':
      return 'stopped'
    case '2':
      return 'starting'
    case '3':
      return 'stopping'
    case '4':
      return 'running'
    case '5':
      return 'continuing'
    case '6':
      return 'pausing'
    case '7':
      return 'paused'
    default:
      return 'unknown'
  }
}

/** Traduz o fabricante da GPU em um encoder provável, sempre marcado como inferência. */
export function inferGpuEncoder(
  vendor: HwGpuVendor | null | undefined
): ProntidaoEncoderInferencia {
  switch (vendor) {
    case 'nvidia':
      return {
        tipo: 'NVENC',
        inferido: true,
        nota: 'NVENC (inferência pelo fabricante NVIDIA); geração e capacidade reais A CONFIRMAR.'
      }
    case 'amd':
      return {
        tipo: 'AMF',
        inferido: true,
        nota: 'AMF (inferência pelo fabricante AMD); geração e capacidade reais A CONFIRMAR.'
      }
    case 'intel':
      return {
        tipo: 'QSV',
        inferido: true,
        nota: 'Quick Sync (inferência pelo fabricante Intel); geração e capacidade reais A CONFIRMAR.'
      }
    default:
      return {
        tipo: null,
        inferido: false,
        nota:
          'Fabricante da GPU não identificado; nenhum encoder de hardware foi inferido. ' +
          'Pode existir encoder por software, mas isso não foi verificado.'
      }
  }
}

export function avaliarServico(estado: ProntidaoServiceEstado): ProntidaoItem {
  switch (estado) {
    case 'running':
      return item('servico', 'ok', 'Serviço KLOUD_GAMESsvc em execução.')
    case 'stopped':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc existe, mas está parado.',
        'Abra o Kloud Games ou verifique de novo; o serviço pode iniciar sob demanda.'
      )
    case 'starting':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc está iniciando.',
        'Aguarde alguns segundos e verifique de novo.'
      )
    case 'stopping':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc está parando.',
        'Aguarde alguns segundos e verifique de novo.'
      )
    case 'continuing':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc está retomando.',
        'Aguarde alguns segundos e verifique de novo.'
      )
    case 'pausing':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc está pausando.',
        'Aguarde alguns segundos e verifique de novo.'
      )
    case 'paused':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc está pausado.',
        'Retome o serviço pelos Serviços do Windows e verifique de novo.'
      )
    case 'missing':
      return item(
        'servico',
        'atencao',
        'O serviço KLOUD_GAMESsvc não foi encontrado nesta máquina.',
        'Instale ou reinstale o Kloud Games pelo Hub.'
      )
    default:
      return item(
        'servico',
        'nao_verificado',
        'Não foi possível ler o estado do serviço KLOUD_GAMESsvc agora.',
        'Verifique de novo; se persistir, confira o serviço nos Serviços do Windows.'
      )
  }
}

export function avaliarProcesso(rodando: boolean): ProntidaoItem {
  if (rodando) return item('processo', 'ok', 'O processo KLOUD_GAMES.exe está em execução.')
  return item(
    'processo',
    'atencao',
    'O KLOUD_GAMES.exe não está aberto; o serviço pode iniciá-lo sob demanda.',
    'Abra o Kloud Games para confirmar que ele sobe corretamente.'
  )
}

export function avaliarPortasTcp(abertas: readonly number[]): ProntidaoItem {
  const validas = new Set(
    abertas.filter((porta) => (PRONTIDAO_TCP_PORTS as readonly number[]).includes(porta))
  )
  const total = PRONTIDAO_TCP_PORTS.length
  const abertasTexto = PRONTIDAO_TCP_PORTS.filter((porta) => validas.has(porta)).join(', ')
  const fechadasTexto = PRONTIDAO_TCP_PORTS.filter((porta) => !validas.has(porta)).join(', ')

  if (validas.size === total) {
    return item(
      'portas_tcp',
      'ok',
      `As ${total} portas TCP (${abertasTexto}) aceitaram conexão em 127.0.0.1.`
    )
  }

  if (validas.size === 0) {
    return item(
      'portas_tcp',
      'atencao',
      `Nenhuma das portas TCP ${PRONTIDAO_TCP_PORTS.join(', ')} aceitou conexão em 127.0.0.1 ` +
        '(serviço parado ou firewall bloqueando).',
      'Pode ser o serviço parado ou o firewall bloqueando. Abra o Kloud Games e verifique de novo.'
    )
  }

  return item(
    'portas_tcp',
    'atencao',
    `Apenas ${validas.size} de ${total} portas TCP aceitaram conexão em 127.0.0.1. ` +
      `Abertas: ${abertasTexto}. Fechadas: ${fechadasTexto}.`,
    'Pode ser o serviço parado ou o firewall bloqueando. Abra o Kloud Games e verifique de novo.'
  )
}

/**
 * UDP não se "conecta": não há como provar abertura daqui sem inventar.
 * Sempre `nao_verificado`, porém marcado como informativo: é uma limitação
 * permanente desta versão e não deve transformar o selo geral em alarme.
 */
export function avaliarPortasUdp(): ProntidaoItem {
  return {
    ...item(
      'portas_udp',
      'nao_verificado',
      `UDP não se conecta, então não é possível provar daqui que as portas ` +
        `${PRONTIDAO_UDP_PORTS[0]}–${PRONTIDAO_UDP_PORTS[PRONTIDAO_UDP_PORTS.length - 1]} ` +
        'estão abertas. Serviço rodando + TCP aberto apenas ' +
        'sugerem que o firewall liberou o app.',
      'Se o Moonlight não conectar, revise as regras de firewall do Kloud Games no Windows.'
    ),
    informativo: true
  }
}

export function avaliarEncoder(gpu: ProntidaoGpuResumo | null | undefined): ProntidaoItem {
  if (!gpu || gpu.vendor === null) {
    return item(
      'encoder',
      'nao_verificado',
      'Não foi possível identificar o adaptador de vídeo primário; o encoder não pode ser inferido.',
      'Verifique de novo; confira o monitor de hardware em Meu PC.'
    )
  }

  const inferencia = inferGpuEncoder(gpu.vendor)
  if (inferencia.tipo === null) {
    return item(
      'encoder',
      'atencao',
      'Fabricante da GPU não identificado; nenhum encoder de hardware (NVENC/AMF/QSV) foi inferido.',
      'Confirme o modelo da placa de vídeo; pode haver apenas encoder por software.'
    )
  }

  return item('encoder', 'ok', inferencia.nota)
}

export function avaliarRede(resumo: ProntidaoRedeResumo | null | undefined): ProntidaoItem {
  if (!resumo || !Number.isFinite(resumo.enviados) || resumo.enviados <= 0) {
    return item(
      'rede',
      'nao_verificado',
      'Nenhuma amostra de ping foi coletada até o alvo.',
      'Escolha o gateway local ou informe um IPv4 e verifique de novo.'
    )
  }

  if (!Number.isFinite(resumo.recebidos) || resumo.recebidos <= 0) {
    return item(
      'rede',
      'nao_verificado',
      'O alvo não respondeu a ICMP; isso pode ser bloqueio de ping, não conclusão de rede ruim.',
      'Teste outro alvo (o gateway local costuma responder) antes de concluir que a rede está ruim.'
    )
  }

  const latencia = resumo.latenciaMediaMs
  if (latencia === null || !Number.isFinite(latencia)) {
    return item(
      'rede',
      'nao_verificado',
      'As respostas não trouxeram uma latência válida para avaliar.',
      'Verifique de novo com o gateway local.'
    )
  }

  const partes = [
    `Latência média ${numero(latencia)} ms`,
    `jitter ${resumo.jitterMs === null ? 'sem amostras suficientes' : `${numero(resumo.jitterMs)} ms`}`,
    `perda ${resumo.perdaPercent === null ? 'não medida' : `${numero(resumo.perdaPercent)}%`}`
  ].join(', ')

  const atencao =
    latencia > PRONTIDAO_REDE_LATENCIA_ATENCAO_MS ||
    (resumo.jitterMs !== null && resumo.jitterMs > PRONTIDAO_REDE_JITTER_ATENCAO_MS) ||
    (resumo.perdaPercent !== null && resumo.perdaPercent >= PRONTIDAO_REDE_PERDA_ATENCAO_PERCENT)

  if (atencao) {
    return item(
      'rede',
      'atencao',
      `${partes}. Acima da referência para streaming local/remoto.`,
      'Prefira cabo, aproxime o PC do roteador e evite downloads durante o jogo.'
    )
  }

  return item(
    'rede',
    'ok',
    `${partes}. Dentro da referência (latência ≤ ${PRONTIDAO_REDE_LATENCIA_ATENCAO_MS} ms, ` +
      `jitter ≤ ${PRONTIDAO_REDE_JITTER_ATENCAO_MS} ms, perda < ${PRONTIDAO_REDE_PERDA_ATENCAO_PERCENT}%).`
  )
}

export function avaliarDisplayStreaming(
  displays: readonly DisplayDescriptor[] | null | undefined
): ProntidaoItem {
  if (!displays || displays.length === 0) {
    return item(
      'display',
      'nao_verificado',
      'Nenhum monitor foi lido para avaliar resolução e taxa de atualização.'
    )
  }

  const display = displays.find((candidate) => candidate.primary) ?? displays[0]
  if (!display) {
    return item('display', 'nao_verificado', 'Nenhum monitor primário foi encontrado.')
  }
  if (
    !Number.isInteger(display.width) ||
    !Number.isInteger(display.height) ||
    display.height <= 0
  ) {
    return item(
      'display',
      'nao_verificado',
      'O monitor primário não informou uma resolução válida.'
    )
  }
  if (!Number.isFinite(display.refreshHz) || display.refreshHz <= 0) {
    return item(
      'display',
      'nao_verificado',
      'O monitor primário não informou uma taxa de atualização válida.'
    )
  }

  const resolucao = display.resolutions.find(
    (candidate) => candidate.width === display.width && candidate.height === display.height
  )
  const taxas = resolucao?.refreshRates.filter((hz) => Number.isFinite(hz) && hz > 0) ?? []
  if (taxas.length === 0) {
    return item(
      'display',
      'nao_verificado',
      `A resolução atual ${display.width} × ${display.height} não tem taxas de atualização conhecidas.`
    )
  }

  const maxima = Math.max(...taxas)
  const base = `${display.width} × ${display.height} @ ${display.refreshHz} Hz`
  if (display.refreshHz >= maxima) {
    return item('display', 'ok', `Monitor principal em ${base} (máximo da resolução).`)
  }

  return item(
    'display',
    'atencao',
    `Monitor principal em ${base}; a mesma resolução aceita até ${maxima} Hz.`,
    'Ajuste a taxa em Configurações do Windows se quiser mais fluidez.'
  )
}

export function avaliarDisco(livrePercent: number | null | undefined): ProntidaoItem {
  if (livrePercent === null || livrePercent === undefined || !Number.isFinite(livrePercent)) {
    return item(
      'disco',
      'nao_verificado',
      'Não foi possível ler o espaço livre do disco do sistema.'
    )
  }

  const percentual = Math.max(0, Math.min(100, livrePercent))
  if (percentual < PRONTIDAO_DISCO_LIVRE_ATENCAO_PERCENT) {
    return item(
      'disco',
      'atencao',
      `O disco do sistema está com ${numero(percentual)}% livre.`,
      'Libere espaço; jogos e gravações de shader precisam de folga no disco.'
    )
  }

  return item('disco', 'ok', `O disco do sistema está com ${numero(percentual)}% livre.`)
}

export function avaliarTemperaturas(
  cpuTemp: number | null | undefined,
  gpuTemp: number | null | undefined
): ProntidaoItem {
  const cpu = typeof cpuTemp === 'number' && Number.isFinite(cpuTemp) ? cpuTemp : null
  const gpu = typeof gpuTemp === 'number' && Number.isFinite(gpuTemp) ? gpuTemp : null

  if (cpu === null && gpu === null) {
    return item(
      'temperatura',
      'nao_verificado',
      'Sensores de temperatura de CPU e GPU indisponíveis (driver ou sensor ausente).',
      'Confira o driver de sensores em Meu PC → Monitor; sem leitura não há como avaliar.'
    )
  }

  const valores = [cpu, gpu].filter((value): value is number => value !== null)
  const maxima = Math.max(...valores)
  const qual = cpu !== null && gpu !== null ? 'CPU/GPU' : cpu !== null ? 'CPU' : 'GPU'
  const detalhe = [
    cpu !== null ? `CPU ${numero(cpu)} °C` : 'CPU sem leitura',
    gpu !== null ? `GPU ${numero(gpu)} °C` : 'GPU sem leitura'
  ].join(', ')

  if (maxima >= PRONTIDAO_TEMP_NAO_PRONTO_C) {
    return item(
      'temperatura',
      'nao_pronto',
      `Temperatura de ${qual} em ${numero(maxima)} °C — acima do limite seguro de ` +
        `${PRONTIDAO_TEMP_NAO_PRONTO_C} °C (${detalhe}).`,
      'Feche jogos/aplicativos pesados e verifique a refrigeração antes de streamar.'
    )
  }

  if (maxima >= PRONTIDAO_TEMP_ATENCAO_C) {
    return item(
      'temperatura',
      'atencao',
      `Temperatura de ${qual} em ${numero(maxima)} °C — acima da referência de ` +
        `${PRONTIDAO_TEMP_ATENCAO_C} °C (${detalhe}).`,
      'Verifique a refrigeração e o fluxo de ar; evite streamar com o PC já quente.'
    )
  }

  return item('temperatura', 'ok', `Temperaturas dentro da referência (${detalhe}).`)
}

/**
 * Selo geral: `nao_pronto` domina entre os itens verificáveis; atenção e não
 * verificado (falha de leitura/sonda) viram atenção. Itens `informativo`
 * (limitação permanente, ex.: UDP) continuam listados mas não alteram o selo.
 * Lista vazia continua atenção — vazio não é prova de que está tudo bem.
 */
export function resumirProntidao(itens: readonly ProntidaoItem[]): ProntidaoGeral {
  if (itens.length === 0) return 'atencao'
  const verificaveis = itens.filter((entry) => entry.informativo !== true)
  if (verificaveis.length === 0) return 'pronto'
  if (verificaveis.some((entry) => entry.status === 'nao_pronto')) return 'nao_pronto'
  if (
    verificaveis.some((entry) => entry.status === 'atencao' || entry.status === 'nao_verificado')
  ) {
    return 'atencao'
  }
  return 'pronto'
}

export interface ComporSnapshotInput {
  supported: boolean
  at?: string | null
  itens: readonly ProntidaoItem[]
  alvoTipo?: ProntidaoAlvoTipo | null
  encoder?: ProntidaoEncoderInferencia | null
  error?: string
}

/** Monta o snapshot com o selo recalculado; nunca aceita um `geral` externo. */
export function comporSnapshot(input: ComporSnapshotInput): ProntidaoSnapshot {
  const itens = [...input.itens]
  return {
    supported: input.supported,
    at: input.at ?? null,
    itens,
    geral: resumirProntidao(itens),
    alvoTipo: input.alvoTipo ?? null,
    encoder: input.encoder ?? null,
    bitrate: PRONTIDAO_BITRATE_REFERENCIA,
    ...(input.error ? { error: input.error } : {})
  }
}

/**
 * Normaliza o parâmetro do IPC. Aceita `undefined`, `{}` ou `{ alvo }` com
 * `gateway` (sem campos extras) ou `manual` + IPv4 estrito. Qualquer chave
 * extra, IPv6/hostname/CIDR ou objeto estranho → `null` (nada sonda).
 */
export function normalizeProntidaoCheckParams(value: unknown): ProntidaoCheckParams | null {
  if (value === undefined) return {}
  const record = asRecord(value)
  if (!record) return null
  for (const key of Object.keys(record)) {
    if (key !== 'alvo') return null
  }

  const rawAlvo = record.alvo
  if (rawAlvo === undefined) return {}
  const alvo = asRecord(rawAlvo)
  if (!alvo) return null

  if (alvo.tipo === 'gateway') {
    for (const key of Object.keys(alvo)) {
      if (key !== 'tipo') return null
    }
    return { alvo: { tipo: 'gateway' } }
  }

  if (alvo.tipo === 'manual') {
    for (const key of Object.keys(alvo)) {
      if (key !== 'tipo' && key !== 'ip') return null
    }
    const ip = alvo.ip
    if (typeof ip !== 'string' || ip.length > 15 || !isValidIpv4(ip)) return null
    return { alvo: { tipo: 'manual', ip } }
  }

  return null
}
