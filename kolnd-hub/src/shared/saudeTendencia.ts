// Contrato puro da "Tendência e alertas de saúde" (Meu PC → Saúde).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `saude-discos.ts`). O main coleta e avalia; o renderer só desenha.
//
// Regras centrais:
// - Histórico é local, agregado e limitado (tempo + quantidade).
// - Nenhum dado pessoal: só métricas, id de disco (DeviceId) e letra do volume.
// - Valor ausente (`null`) nunca vira 0, nunca estima e nunca rearma alerta.
// - Entrada inválida (config.json editado à mão) nunca derruba a leitura.

/** Tipos fechados de alerta de saúde. */
export type SaudeAlertaTipo =
  | 'cpu-temp-alta'
  | 'gpu-temp-alta'
  | 'disco-desgaste-alto'
  | 'disco-desgaste-critico'
  | 'disco-livre-baixo'

export const SAUDE_ALERTA_TIPOS: readonly SaudeAlertaTipo[] = [
  'cpu-temp-alta',
  'gpu-temp-alta',
  'disco-desgaste-alto',
  'disco-desgaste-critico',
  'disco-livre-baixo'
]

export type SaudeAmostraNivel = 'ok' | 'atencao' | 'critico' | 'desconhecido'

export interface SaudeAmostraVolume {
  /** Letra normalizada ("C:"). Rótulo, sistema de arquivos e tamanho NÃO entram. */
  letra: string
  /** Percentual livre 0–100; null quando o Windows não informou. */
  livrePercent: number | null
}

export interface SaudeAmostraDisco {
  /** DeviceId/Number do Windows — nunca número de série. */
  id: string
  saude: SaudeAmostraNivel
  /** Desgaste 0–100; null sem leitura autorizada com administrador. */
  desgaste: number | null
  /** Temperatura em °C; null sem leitura autorizada com administrador. */
  temperaturaC: number | null
  volumes: SaudeAmostraVolume[]
}

/** Uma amostra do histórico local (agregada, sem dado pessoal). */
export interface SaudeAmostra {
  /** ISO da coleta. */
  at: string
  cpuTempC: number | null
  gpuTempC: number | null
  ramUsedPercent: number | null
  discos: SaudeAmostraDisco[]
}

export interface SaudeAlertaEstado {
  /** Condição está ativa (persistido: reiniciar o Hub não reavisa todo dia). */
  ativo: boolean
  /** `YYYY-MM-DD` local do último aviso; null = nunca avisou. */
  ultimoEnvio: string | null
}

export interface SaudeAlertasPrefs {
  /** Opt-in: default desligado. */
  habilitado: boolean
  estados: Partial<Record<SaudeAlertaTipo, SaudeAlertaEstado>>
}

/** Resultado da avaliação: prefs novas + tipos que devem virar notificação. */
export interface SaudeAlertaAvaliacao {
  prefs: SaudeAlertasPrefs
  notificar: SaudeAlertaTipo[]
}

/** Ponto de uma série de gráfico; `at` em epoch ms e `valor` já numérico. */
export interface SaudePonto {
  at: number
  valor: number
}

/** Seção de Saúde para onde o clique da notificação leva. */
export type SaudeOpenSection = 'visao' | 'discos'

export interface SaudeOpenPayload {
  section: SaudeOpenSection
}

export interface SaudeSerieResumo {
  minimo: number
  media: number
  maximo: number
  ultimo: number
  total: number
}

/** Intervalo do amostrador único no main: 30 min. */
export const SAUDE_SAMPLE_INTERVAL_MS = 30 * 60_000

/** Cap de quantidade (com 30 min cobre ~10,4 dias; o cap de tempo é a 2ª guarda). */
export const SAUDE_HISTORY_MAX_SAMPLES = 500
export const SAUDE_HISTORY_MAX_AGE_DAYS = 30
/** Tetos por amostra — também limitam um `config.json` editado à mão. */
export const SAUDE_HISTORY_MAX_DISKS = 16
export const SAUDE_HISTORY_MAX_VOLUMES = 32
export const SAUDE_HISTORY_MAX_ID = 64

const DIA_MS = 24 * 60 * 60_000
const MAX_AT_LENGTH = 40
const MAX_VOLUME_LETRA = 8

/** Limites de entrada e histerese (entra no limite, rearma abaixo dele). */
export const SAUDE_ALERTA_LIMITES = {
  cpuTempAlta: { entra: 85, rearma: 80 },
  gpuTempAlta: { entra: 85, rearma: 80 },
  discoDesgasteAlto: { entra: 80, rearma: 75 },
  discoDesgasteCritico: { entra: 90, rearma: 85 },
  discoLivreBaixo: { entra: 10, rearma: 12 }
} as const

export function defaultSaudeAlertasPrefs(): SaudeAlertasPrefs {
  return { habilitado: false, estados: {} }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function clampPercent(value: unknown): number | null {
  const number = asFiniteNumber(value)
  if (number === null) return null
  return Math.min(100, Math.max(0, number))
}

function asTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().slice(0, MAX_AT_LENGTH)
  if (!text || !Number.isFinite(Date.parse(text))) return null
  return text
}

function asDiscoId(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, SAUDE_HISTORY_MAX_ID)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function asLetra(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value
    .trim()
    .slice(0, MAX_VOLUME_LETRA)
    .toUpperCase()
    .match(/^([A-Z]):?$/)
  return match ? `${match[1]}:` : null
}

function asNivel(value: unknown): SaudeAmostraNivel {
  return value === 'ok' || value === 'atencao' || value === 'critico' || value === 'desconhecido'
    ? value
    : 'desconhecido'
}

function normalizeVolume(input: unknown): SaudeAmostraVolume | null {
  const raw = asRecord(input)
  if (!raw) return null
  const letra = asLetra(raw.letra)
  if (!letra) return null
  return { letra, livrePercent: clampPercent(raw.livrePercent) }
}

/**
 * Normaliza uma amostra vinda do disco ou do main.
 *
 * Só os campos permitidos são copiados: `nome`, `rotulo`, `serial`, IP etc. de
 * objetos de origem nunca entram na amostra persistida. Entrada sem `at` válido
 * → null (é descartada, nunca derruba o histórico inteiro).
 */
export function normalizeSaudeAmostra(input: unknown): SaudeAmostra | null {
  const raw = asRecord(input)
  if (!raw) return null
  const at = asTimestamp(raw.at)
  if (!at) return null

  const discos: SaudeAmostraDisco[] = []
  let volumesRestantes = SAUDE_HISTORY_MAX_VOLUMES
  for (const item of asArray(raw.discos).slice(0, SAUDE_HISTORY_MAX_DISKS)) {
    const disco = asRecord(item)
    if (!disco) continue
    const id = asDiscoId(disco.id)
    if (!id) continue
    const volumes: SaudeAmostraVolume[] = []
    for (const volumeInput of asArray(disco.volumes)) {
      if (volumesRestantes <= 0) break
      const volume = normalizeVolume(volumeInput)
      if (!volume) continue
      volumes.push(volume)
      volumesRestantes -= 1
    }
    discos.push({
      id,
      saude: asNivel(disco.saude),
      desgaste: clampPercent(disco.desgaste),
      temperaturaC: asFiniteNumber(disco.temperaturaC),
      volumes
    })
  }

  return {
    at,
    cpuTempC: asFiniteNumber(raw.cpuTempC),
    gpuTempC: asFiniteNumber(raw.gpuTempC),
    ramUsedPercent: clampPercent(raw.ramUsedPercent),
    discos
  }
}

function sortRecentePrimeiro(amostras: SaudeAmostra[]): SaudeAmostra[] {
  return [...amostras].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/**
 * Normaliza/poda o histórico: descarta inválidos, deduplica por `at`, ordena do
 * mais recente para o mais antigo, aplica o cap de 500 e a poda de 30 dias.
 * `now` é injetável para os testes não dependerem do relógio.
 */
export function normalizeSaudeHistory(input: unknown, now: number = Date.now()): SaudeAmostra[] {
  if (!Array.isArray(input)) return []
  const limite = now - SAUDE_HISTORY_MAX_AGE_DAYS * DIA_MS
  const vistos = new Set<string>()
  const validas: SaudeAmostra[] = []
  for (const item of input) {
    const amostra = normalizeSaudeAmostra(item)
    if (!amostra || vistos.has(amostra.at)) continue
    if (Date.parse(amostra.at) < limite) continue
    vistos.add(amostra.at)
    validas.push(amostra)
    if (validas.length >= SAUDE_HISTORY_MAX_SAMPLES) break
  }
  return sortRecentePrimeiro(validas).slice(0, SAUDE_HISTORY_MAX_SAMPLES)
}

/**
 * Insere uma amostra no histórico (mais recente primeiro) e aplica poda + cap
 * na mesma escrita. Amostra inválida → devolve o histórico apenas normalizado.
 */
export function appendSaudeAmostra(
  historico: unknown,
  amostra: unknown,
  now: number = Date.now()
): SaudeAmostra[] {
  const atual = normalizeSaudeHistory(historico, now)
  const nova = normalizeSaudeAmostra(amostra)
  if (!nova) return atual
  return normalizeSaudeHistory([nova, ...atual], now)
}

function asLocalDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(`${text}T00:00:00`))
    ? text
    : null
}

/** Rótulo curto com plural/singular de dias (ex.: "1 dia", "3 dias"). */
export function descreverDias(dias: number): string {
  const valor = Math.max(0, Math.round(dias))
  return `${valor} ${valor === 1 ? 'dia' : 'dias'}`
}

/** Data local no formato `YYYY-MM-DD` (o "dia" do dedupe de alertas). */
export function hojeLocal(date: Date | number = new Date()): string {
  const value = typeof date === 'number' ? new Date(date) : date
  const ano = value.getFullYear()
  const mes = String(value.getMonth() + 1).padStart(2, '0')
  const dia = String(value.getDate()).padStart(2, '0')
  return `${ano}-${mes}-${dia}`
}

/** Normaliza as preferências de alerta: só tipos conhecidos e datas válidas. */
export function normalizeSaudeAlertas(input: unknown): SaudeAlertasPrefs {
  const raw = asRecord(input)
  if (!raw) return defaultSaudeAlertasPrefs()
  const estadosRaw = asRecord(raw.estados) ?? {}
  const estados: Partial<Record<SaudeAlertaTipo, SaudeAlertaEstado>> = {}
  for (const tipo of SAUDE_ALERTA_TIPOS) {
    const estadoRaw = asRecord(estadosRaw[tipo])
    if (!estadoRaw) continue
    estados[tipo] = {
      ativo: estadoRaw.ativo === true,
      ultimoEnvio: asLocalDate(estadoRaw.ultimoEnvio)
    }
  }
  return { habilitado: raw.habilitado === true, estados }
}

function estadoDe(prefs: SaudeAlertasPrefs, tipo: SaudeAlertaTipo): SaudeAlertaEstado {
  return prefs.estados[tipo] ?? { ativo: false, ultimoEnvio: null }
}

function maiorValor(
  amostra: SaudeAmostra,
  ler: (disco: SaudeAmostraDisco) => number | null
): number | null {
  let maior: number | null = null
  for (const disco of amostra.discos) {
    const valor = ler(disco)
    if (valor === null) continue
    if (maior === null || valor > maior) maior = valor
  }
  return maior
}

function menorLivrePercent(amostra: SaudeAmostra): number | null {
  let menor: number | null = null
  for (const disco of amostra.discos) {
    for (const volume of disco.volumes) {
      if (volume.livrePercent === null) continue
      if (menor === null || volume.livrePercent < menor) menor = volume.livrePercent
    }
  }
  return menor
}

/**
 * Avalia alertas com histerese, borda de subida e dedupe diário.
 *
 * - `null` = desconhecido: o estado fica como está (não rearma, não avisa).
 * - Entrada só na borda de subida (`ativo: false`), no máximo 1 aviso por tipo
 *   por dia local.
 * - Desgaste "alto" não notifica enquanto "crítico" está ativo/entrou no lote.
 */
export function avaliarSaudeAlertas(
  amostra: SaudeAmostra,
  prefsInput: unknown,
  now: number = Date.now()
): SaudeAlertaAvaliacao {
  const prefs = normalizeSaudeAlertas(prefsInput)
  if (!prefs.habilitado) return { prefs, notificar: [] }

  const hoje = hojeLocal(now)
  const estados: Partial<Record<SaudeAlertaTipo, SaudeAlertaEstado>> = { ...prefs.estados }
  const notificar: SaudeAlertaTipo[] = []

  function aplicar(tipo: SaudeAlertaTipo, condicao: boolean | null): boolean {
    const estado = estadoDe({ habilitado: true, estados }, tipo)
    if (condicao === null) {
      estados[tipo] = estado
      return estado.ativo
    }
    if (!condicao) {
      estados[tipo] = { ativo: false, ultimoEnvio: estado.ultimoEnvio }
      return false
    }
    if (estado.ativo) {
      estados[tipo] = estado
      return true
    }
    const deveEnviar = estado.ultimoEnvio !== hoje
    estados[tipo] = {
      ativo: true,
      ultimoEnvio: deveEnviar ? hoje : estado.ultimoEnvio
    }
    if (deveEnviar) notificar.push(tipo)
    return true
  }

  const cpu = amostra.cpuTempC
  aplicar(
    'cpu-temp-alta',
    cpu === null
      ? null
      : cpu >= SAUDE_ALERTA_LIMITES.cpuTempAlta.entra
        ? true
        : cpu < SAUDE_ALERTA_LIMITES.cpuTempAlta.rearma
          ? false
          : null
  )

  const gpu = amostra.gpuTempC
  aplicar(
    'gpu-temp-alta',
    gpu === null
      ? null
      : gpu >= SAUDE_ALERTA_LIMITES.gpuTempAlta.entra
        ? true
        : gpu < SAUDE_ALERTA_LIMITES.gpuTempAlta.rearma
          ? false
          : null
  )

  const desgaste = maiorValor(amostra, (disco) => disco.desgaste)
  const criticoAtivo = aplicar(
    'disco-desgaste-critico',
    desgaste === null
      ? null
      : desgaste >= SAUDE_ALERTA_LIMITES.discoDesgasteCritico.entra
        ? true
        : desgaste < SAUDE_ALERTA_LIMITES.discoDesgasteCritico.rearma
          ? false
          : null
  )
  const altoAtivo = aplicar(
    'disco-desgaste-alto',
    desgaste === null
      ? null
      : desgaste >= SAUDE_ALERTA_LIMITES.discoDesgasteAlto.entra
        ? true
        : desgaste < SAUDE_ALERTA_LIMITES.discoDesgasteAlto.rearma
          ? false
          : null
  )

  // Crítico é mais grave: se está ativo (ou entrou neste lote), o "alto" não
  // vira notificação separada. O estado de "alto" continua coerente para a
  // histerese quando o crítico rearmar.
  if (criticoAtivo && altoAtivo) {
    const indice = notificar.indexOf('disco-desgaste-alto')
    if (indice >= 0) {
      notificar.splice(indice, 1)
      const estadoAlto = estadoDe({ habilitado: true, estados }, 'disco-desgaste-alto')
      // O aviso suprimido não pode reavisar no mesmo dia quando o crítico sair.
      estados['disco-desgaste-alto'] = { ...estadoAlto, ultimoEnvio: hoje }
    }
  }

  const livre = menorLivrePercent(amostra)
  aplicar(
    'disco-livre-baixo',
    livre === null
      ? null
      : livre < SAUDE_ALERTA_LIMITES.discoLivreBaixo.entra
        ? true
        : livre >= SAUDE_ALERTA_LIMITES.discoLivreBaixo.rearma
          ? false
          : null
  )

  return { prefs: { habilitado: true, estados }, notificar }
}

function paraPontos(
  amostras: readonly SaudeAmostra[],
  ler: (amostra: SaudeAmostra) => number | null
): SaudePonto[] {
  const pontos: SaudePonto[] = []
  for (const amostra of amostras) {
    const valor = ler(amostra)
    if (valor === null || !Number.isFinite(valor)) continue
    pontos.push({ at: Date.parse(amostra.at), valor })
  }
  return pontos.sort((a, b) => a.at - b.at)
}

/** Série cronológica (mais antiga → mais recente) das temperaturas de CPU/GPU. */
export function buildSerieTemperatura(historico: readonly SaudeAmostra[]): {
  cpu: SaudePonto[]
  gpu: SaudePonto[]
} {
  return {
    cpu: paraPontos(historico, (amostra) => amostra.cpuTempC),
    gpu: paraPontos(historico, (amostra) => amostra.gpuTempC)
  }
}

/** Série cronológica de desgaste/temperatura de um disco específico (DeviceId). */
export function buildSerieDisco(
  historico: readonly SaudeAmostra[],
  discoId: string
): { desgaste: SaudePonto[]; temperatura: SaudePonto[] } {
  const pontos = (ler: (disco: SaudeAmostraDisco) => number | null): SaudePonto[] => {
    const out: SaudePonto[] = []
    for (const amostra of historico) {
      const disco = amostra.discos.find((item) => item.id === discoId)
      if (!disco) continue
      const valor = ler(disco)
      if (valor === null || !Number.isFinite(valor)) continue
      out.push({ at: Date.parse(amostra.at), valor })
    }
    return out.sort((a, b) => a.at - b.at)
  }
  return {
    desgaste: pontos((disco) => disco.desgaste),
    temperatura: pontos((disco) => disco.temperaturaC)
  }
}

/** Resumo mín/média/máx/último de uma série; null quando não há pontos. */
export function resumirSerie(pontos: readonly SaudePonto[]): SaudeSerieResumo | null {
  if (pontos.length === 0) return null
  let minimo = Infinity
  let maximo = -Infinity
  let soma = 0
  for (const ponto of pontos) {
    minimo = Math.min(minimo, ponto.valor)
    maximo = Math.max(maximo, ponto.valor)
    soma += ponto.valor
  }
  return {
    minimo,
    media: soma / pontos.length,
    maximo,
    ultimo: pontos[pontos.length - 1].valor,
    total: pontos.length
  }
}

/**
 * Faixa vertical do gráfico com folga; limites opcionais prendem a escala (ex.:
 * desgaste sempre 0–100). Sem pontos usa a faixa padrão informada ou 0–100.
 */
export function calcularFaixaY(
  pontos: readonly SaudePonto[],
  opcoes: { minimo?: number; maximo?: number; folga?: number } = {}
): { min: number; max: number } {
  const piso = opcoes.minimo ?? 0
  const teto = opcoes.maximo ?? 100
  if (pontos.length === 0) return { min: piso, max: teto }

  let menor = Infinity
  let maior = -Infinity
  for (const ponto of pontos) {
    menor = Math.min(menor, ponto.valor)
    maior = Math.max(maior, ponto.valor)
  }
  const folga = opcoes.folga ?? Math.max(2, (maior - menor) * 0.1)
  let min = opcoes.minimo ?? menor - folga
  let max = opcoes.maximo ?? maior + folga
  if (max - min < 1) {
    min -= 0.5
    max += 0.5
  }
  return { min: Math.max(piso, min), max: Math.min(teto, max) }
}

/**
 * Polilinha SVG em escala temporal real (não por índice). X usa o intervalo
 * entre o primeiro e o último ponto; um único ponto fica centralizado.
 */
export function construirPolilinha(
  pontos: readonly SaudePonto[],
  largura: number,
  altura: number,
  faixa: { min: number; max: number }
): string {
  if (pontos.length === 0 || largura <= 0 || altura <= 0) return ''
  const inicio = pontos[0].at
  const fim = pontos[pontos.length - 1].at
  const intervalo = fim - inicio
  const amplitude = faixa.max - faixa.min || 1
  return pontos
    .map((ponto) => {
      const x = intervalo > 0 ? ((ponto.at - inicio) / intervalo) * largura : largura / 2
      const y = altura - ((ponto.valor - faixa.min) / amplitude) * altura
      const clampX = Math.min(largura, Math.max(0, x))
      const clampY = Math.min(altura, Math.max(0, y))
      return `${clampX.toFixed(1)},${clampY.toFixed(1)}`
    })
    .join(' ')
}

/**
 * Reduz a série para no máximo `maximo` pontos preservando primeiro/último
 * (a tabela acessível não precisa de 500 linhas).
 */
export function reduzirPontos(pontos: readonly SaudePonto[], maximo: number): SaudePonto[] {
  if (maximo <= 0) return []
  if (pontos.length <= maximo) return [...pontos]
  if (maximo === 1) return [pontos[pontos.length - 1]]
  const out: SaudePonto[] = []
  for (let i = 0; i < maximo; i += 1) {
    const indice = Math.round((i * (pontos.length - 1)) / (maximo - 1))
    out.push(pontos[indice])
  }
  return out
}
